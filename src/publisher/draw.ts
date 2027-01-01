// Draws a site version's files a part at a time. The plan says what every file is made from; a file already drawn from
// the same things is listed as it is, and the rest are drawn in batches that hold only the texts they show. What a batch
// drew is stored and remembered before the next begins, so a run that ends, for whatever reason, leaves the next one
// only what is left.

import { SEARCH_INDEX_PATH } from "../render/search";
import { DEFAULT_SETTINGS } from "../db/settings";
import { PUBLISH, TEXT_LIMITS } from "../config";
import { sha256Hex } from "../lib/crypto";
import { hasOwnPage, parseFields } from "../render/entry-fields";
import type { BuildInput } from "../render/input";
import { type AssetLoader, includeEntryScripts, planSite, type PlannedFile } from "../render/site";
import { mergeVideos, NO_VIDEOS, type VideoServices } from "../render/videos";
import { type DrawnMemory, fingerprints, listedAs, type ReadValues } from "./drawn";
import { presentation, snapshot, type ContentIndex } from "./snapshot";
import type { VersionList } from "./version";

/** A build input whose entries' texts are read a few at a time. */
export interface BuildSource {
  input: BuildInput;
  /** The length of a published copy, its text and all, in characters. */
  sizeOf(publicationId: string): number;
  hasText(publicationId: string): boolean;
  read(publicationIds: readonly string[]): Promise<void>;
  /** The texts asked for since the last call that were not there. */
  takeMissing(): string[];
  /** Lets go of every text read. */
  release(): void;
}

/** Where drawn bytes go. Each answers the object's key, once the object is there. */
export interface ObjectStore {
  put(bytes: Uint8Array, contentType: string): Promise<string>;
  /** A file made of parts: `hash` names its content, and `chunks` gives it in order. */
  putParts(hash: string, chunks: () => Iterable<Uint8Array>, length: number, contentType: string): Promise<string>;
}

export interface SiteDrawing {
  delivery?: "static" | "hybrid";
  source: BuildSource;
  loadAsset: AssetLoader;
  memory: DrawnMemory;
  objects: ObjectStore;
  /** Throws when the runner may no longer work. Called after every write. */
  checkRunner?: () => void;
  /** Whether this run has worked long enough. */
  isOver?: () => boolean;
  /** Told which video services the pages embed; answers when that last changed. */
  videosChangedAt?: (videos: VideoServices) => string | undefined;
}

export type DrawnSite = Pick<VersionList, "paths" | "redirects" | "notFound" | "content" | "design">;

interface Job {
  texts: string[];
  run: () => Promise<void>;
}

/** Jobs without a text to read, such as lists, per batch. */
const JOBS_PER_BATCH = 200;

const toBytes = (body: string | Uint8Array): Uint8Array => (typeof body === "string" ? new TextEncoder().encode(body) : body);

/**
 * Runs `work` on every item, PUBLISH.uploadsAtOnce at a time, until `isOver`. After a failure nothing new starts, and the
 * error is thrown once the work under way has ended, so nothing is written after this returns.
 */
export async function eachAtOnce<T>(items: readonly T[], work: (item: T) => Promise<void>, isOver: () => boolean, concurrency: number = PUBLISH.uploadsAtOnce): Promise<void> {
  let next = 0;
  const lane = async () => {
    try {
      while (next < items.length && !isOver()) await work(items[next++]!);
    } catch (error) {
      next = items.length;
      throw error;
    }
  };
  const failed = (await Promise.allSettled(Array.from({ length: concurrency }, lane))).find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

/** Splits jobs into batches whose texts together stay under TEXT_LIMITS, whatever their number. One long text is a batch of its own. */
function batchesOf(jobs: readonly Job[], sizeOf: (publicationId: string) => number): { jobs: Job[]; texts: Set<string> }[] {
  const batches: { jobs: Job[]; texts: Set<string> }[] = [];
  let chars = 0;
  for (const job of jobs) {
    let batch = batches.at(-1);
    const added = (texts: ReadonlySet<string>) => job.texts.filter((id) => !texts.has(id)).reduce((sum, id) => sum + sizeOf(id), 0);
    if (!batch || batch.jobs.length === JOBS_PER_BATCH || (batch.texts.size > 0 && chars + added(batch.texts) > TEXT_LIMITS.readChars)) {
      batches.push((batch = { jobs: [], texts: new Set() }));
      chars = 0;
    }
    chars += added(batch.texts);
    batch.jobs.push(job);
    for (const id of job.texts) batch.texts.add(id);
  }
  return batches;
}

/** Draws every file, or answers null when the run was over before the last one; what it drew is remembered. */
export async function drawSite({ delivery, source, loadAsset, memory, objects, checkRunner = () => undefined, isOver = () => false, videosChangedAt }: SiteDrawing): Promise<DrawnSite | null> {
  const { input } = source;
  let videos = NO_VIDEOS;
  const plan = await planSite(input, loadAsset, {
    texts: { factsOf: (id) => memory.factsOf(id), keepFacts: (id, facts) => memory.keepFacts(id, facts), hasText: (id) => source.hasText(id) },
    assetPathOf: (name) => memory.assetPathOf(name),
    keepAssetPath: (name, path) => memory.keepAssetPath(name, path),
    get videos() {
      return videos;
    },
  });
  if (delivery === "hybrid") await includeEntryScripts(plan.files);
  const { texts } = plan;

  /** Answers false when the run was over first. */
  const runAll = async (jobs: Job[]): Promise<boolean> => {
    let done = 0;
    // Every run does some of the work, however short it is, so the last one always comes.
    const mustEnd = () => done > 0 && isOver();
    for (const batch of batchesOf(jobs, source.sizeOf)) {
      if (mustEnd()) break;
      await source.read([...batch.texts]);
      await eachAtOnce(batch.jobs, async (job) => {
        await job.run();
        done += 1;
        checkRunner();
      }, mustEnd);
      source.release();
    }
    return done === jobs.length;
  };
  /** Draws, reads the texts the drawing turned out to need, and draws again until it had them all. */
  const withTexts = async <T>(draw: () => T): Promise<{ result: T; reads: string[] }> => {
    for (;;) {
      const drawn = texts.watch(draw);
      const missing = source.takeMissing();
      if (missing.length === 0) return drawn;
      await source.read(missing);
    }
  };

  // Lists and the privacy policy show facts about many texts, so every text's facts are known before anything is drawn.
  const unknown = input.entries.filter((copy) => !texts.knownFacts(copy));
  if (!(await runAll(unknown.map((copy) => ({ texts: [copy.publicationId], run: async () => void (await withTexts(() => texts.factsOf(copy))) }))))) return null;
  videos = input.entries.filter((copy) => hasOwnPage({ type: copy.type, fields: parseFields(copy.fields_json) })).map((copy) => texts.factsOf(copy).videos).reduce(mergeVideos, NO_VIDEOS);
  if (videosChangedAt) input.videosChangedAt = videosChangedAt(videos);

  let content: ContentIndex | undefined;
  if (delivery) {
    const result = await snapshot(source, plan, videos, memory, objects, checkRunner, isOver);
    if (!result) return null;
    content = result;
  }
  const valuesNow = new Map<string, string>();
  const valueOf = (read: string): string => {
    const value = valuesNow.get(read) ?? texts.valueOf(read);
    valuesNow.set(read, value);
    return value;
  };
  const paths: DrawnSite["paths"] = {};
  const drawFile = async (file: PlannedFile, fingerprint: string | null) => {
    const { result, reads } = await withTexts(() => file.draw());
    const key = await objects.put(toBytes(await result), file.contentType);
    // A file drawn every time is remembered by its content, so it is stored once.
    if (fingerprint) memory.keepKey(fingerprint, key, reads.map((read): ReadValues[number] => [read, valueOf(read)]));
    else memory.keepKey(`content:${key}`, key);
    return listedAs(file, key);
  };

  const fingerprintOf = await fingerprints(plan.shared);
  const jobs: Job[] = [];
  const pieced: [path: string, file: PlannedFile, fingerprint: string][] = [];
  const everyTime: [path: string, file: PlannedFile][] = [];
  for (const [path, file] of plan.files) {
    // The route window and its packs describe the whole document. Hashing
    // the global design into every route would rewrite every route shard.
    if (delivery === "hybrid" && plan.windows.has(path)) {
      paths[path] = listedAs(file, "render");
      continue;
    }
    const fingerprint = await fingerprintOf(path, file);
    const known = fingerprint && memory.keyOf(fingerprint, valueOf);
    if (known) paths[path] = listedAs(file, known);
    else if (!fingerprint) everyTime.push([path, file]);
    else if (file.pieces) pieced.push([path, file, fingerprint]);
    else jobs.push({ texts: file.texts, run: async () => void (paths[path] = await drawFile(file, fingerprint)) });
  }
  for (const [, { pieces }] of pieced) {
    for (const { publicationId, madeFrom, draw } of pieces!.parts) {
      if (memory.partOf(publicationId, pieces!.kind, madeFrom)) continue;
      const run = async () => {
        const text = (await withTexts(draw)).result;
        const bytes = toBytes(text);
        memory.keepPart(publicationId, pieces!.kind, madeFrom, { hash: await sha256Hex(bytes), length: bytes.length }, text);
      };
      jobs.push({ texts: [publicationId], run });
    }
  }
  // An entry's page and its parts of the long files are drawn together, so its text is read once.
  const placeOf = new Map(input.entries.map((copy, place) => [copy.publicationId, place]));
  const place = (job: Job) => placeOf.get(job.texts[0] ?? "") ?? Infinity;
  const inOrder = jobs.map((job) => ({ job, at: place(job) })).sort((a, b) => (a.at === b.at ? 0 : a.at - b.at));
  if (!(await runAll(inOrder.map(({ job }) => job)))) return null;

  for (const [path, file, fingerprint] of pieced) {
    const key = await storePieces(file, memory, objects);
    memory.keepKey(fingerprint, key);
    paths[path] = listedAs(file, key);
    checkRunner();
  }
  for (const [path, file] of everyTime) {
    paths[path] = await drawFile(file, null);
    checkRunner();
  }
  const notFoundPrint = (await fingerprintOf("/404", plan.notFound))!;
  const knownNotFound = memory.keyOf(notFoundPrint, valueOf);
  const notFound = knownNotFound ? listedAs(plan.notFound, knownNotFound) : await drawFile(plan.notFound, notFoundPrint);
  source.release();
  if (content) {
    const index = paths[SEARCH_INDEX_PATH];
    if (index) index.searchCovers = [...(input.settings.reading.search ?? DEFAULT_SETTINGS.reading.search).covers];
    for (const [path, window] of plan.windows) paths[path]!.page = window;
  }
  return { paths, notFound, redirects: Object.fromEntries(plan.redirects), ...(content ? { content, ...(delivery === "hybrid" ? { design: { ...plan.design, input: presentation(input), assets: {} } } : {}) } : {}) };
}

/** Puts a long file together from its remembered parts, one in memory at a time. */
async function storePieces(file: PlannedFile, memory: DrawnMemory, objects: ObjectStore): Promise<string> {
  const { kind, before, between, after, parts } = file.pieces!;
  const [first, middle, last] = [before, between, after].map(toBytes) as [Uint8Array, Uint8Array, Uint8Array];
  const known = parts.map(({ publicationId, madeFrom }) => {
    const part = memory.partOf(publicationId, kind, madeFrom);
    if (!part) throw new Error(`A part of the ${kind} file is missing.`);
    return part;
  });
  const length = first.length + last.length + middle.length * Math.max(0, parts.length - 1) + known.reduce((sum, part) => sum + part.length, 0);
  function* chunks(): Generator<Uint8Array> {
    yield first;
    for (const [index, { publicationId }] of parts.entries()) {
      if (index > 0) yield middle;
      yield toBytes(memory.textOfPart(publicationId, kind));
    }
    yield last;
  }
  // The name comes from the parts' own hashes, so the same content has the same name without being put together first.
  const hash = await sha256Hex(toBytes(JSON.stringify([before, between, after, ...known.map((part) => part.hash)])));
  return objects.putParts(hash, chunks, length, file.contentType);
}

/** For a site that is compared and not stored: keys as the Publisher gives them, and nothing written. */
export const keysOnly = (prefix: string): ObjectStore => ({
  put: async (bytes) => `${prefix}${await sha256Hex(bytes)}`,
  putParts: async (hash) => `${prefix}${hash}`,
});
