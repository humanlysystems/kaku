// What a site version changed, for Settings › Site versions: a one-line summary worked out from the
// site operations it applied, the people behind them, and what Make live would add, remove or change.
// The last is drawn by the build's own code from what it would read. Nothing here writes a page or changes
// what is live.

import { entryTitle, FROZEN_TITLE_COLUMNS_SQL, TITLE_COLUMNS_SQL } from "../content/note";
import type { BuildInput } from "../render/input";
import { assetLoader, readBuildSource } from "./build";
import { OBJECT_PREFIX } from "./version";
import { drawSite, keysOnly } from "./draw";
import { type DrawnMemory, emptyMemory } from "./drawn";
import type { VersionList } from "./version";

/** Theme files are content-named, so their paths change with every theme edit and say nothing to a reader. */
const THEME_FILE_PREFIX = "/_kaku/site/";
/** A version that applied more operations than this is summarised by count alone. */
const OPS_READ = 200;

interface VersionRow {
  id: string;
  generation: number;
  applied_seq: number;
}

interface OpRow {
  kind: string;
  payload_json: string;
}

interface OpPayload {
  isSize?: boolean;
  entryId?: string;
  publicationId?: string;
  siteVersionId?: string;
  locations?: string[];
}

/** Operations that only move a schedule change nothing visitors see, so the summary leaves them out. */
const SILENT_KINDS = new Set(["schedule", "cancel_schedule"]);

const quoted = (title: string | undefined): string => `“${title?.trim() || "Untitled"}”`;

async function titlesById(db: D1Database, sql: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { results } = await db.prepare(sql).bind(JSON.stringify(ids)).all<{ id: string; type: string; title: string | null; body_json: string | null }>();
  return new Map(results.map((row) => [row.id, entryTitle(row)]));
}

/** What the entries with these ids are called now. */
export const entryTitles = (db: D1Database, ids: string[]): Promise<Map<string, string>> => titlesById(db, `SELECT id, ${TITLE_COLUMNS_SQL} FROM entries WHERE id IN (SELECT value FROM json_each(?))`, ids);

/** The sentence for one operation; identical sentences count once, such as two comment changes on one post. */
function describe(op: OpRow, payload: OpPayload, publicationTitles: Map<string, string>, entryTitles: Map<string, string>, generations: Map<string, number>): string {
  switch (op.kind) {
    case "publish":
    case "due_publish":
      return `Published ${quoted(publicationTitles.get(payload.publicationId ?? ""))}`;
    case "unpublish":
      return `Unpublished ${quoted(entryTitles.get(payload.entryId ?? ""))}`;
    case "comments":
      return `Comments on ${quoted(entryTitles.get(payload.entryId ?? ""))}`;
    case "settings":
      return "Settings changed";
    case "profile":
      return "Profile changed";
    case "media":
      return payload.isSize ? "Picture sizes put right" : "Alt text changed";
    case "redirect":
    case "drop_redirect":
      return "Redirects changed";
    case "order":
      return "Projects reordered";
    case "menus":
      return payload.locations?.length === 1 ? `Changed the ${payload.locations[0]} menu` : "Menus changed";
    case "make_live": {
      const generation = generations.get(payload.siteVersionId ?? "");
      return generation ? `Made v${generation} live` : "Made an earlier version live";
    }
    default:
      return "Rebuilt";
  }
}

const parsePayload = (json: string): OpPayload => {
  try {
    return JSON.parse(json) as OpPayload;
  } catch {
    return {};
  }
};

/**
 * The summary of one site version: the operations after the previous version that went live, up to
 * and including its own applied_seq. A failed build's operations are carried by the next version that
 * went live, so they are counted there.
 */
export async function summarizeVersion(db: D1Database, version: VersionRow): Promise<string> {
  const previous = await db
    .prepare("SELECT MAX(applied_seq) AS seq FROM site_versions WHERE status IN ('live', 'replaced') AND generation < ?")
    .bind(version.generation)
    .first<{ seq: number | null }>();
  const { results: ops } = await db
    .prepare("SELECT kind, payload_json FROM site_ops WHERE seq > ? AND seq <= ? ORDER BY seq LIMIT ?")
    .bind(previous?.seq ?? 0, version.applied_seq, OPS_READ)
    .all<OpRow>();
  const shown = ops.filter((op) => !SILENT_KINDS.has(op.kind)).map((op) => ({ op, payload: parsePayload(op.payload_json) }));
  if (!shown.length) return "Rebuilt";
  if (shown.length >= OPS_READ) return `${shown.length}+ changes`;
  const ids = (key: keyof OpPayload) => [...new Set(shown.map(({ payload }) => payload[key]).filter((id): id is string => typeof id === "string"))];
  const [publicationTitles, currentTitles, generationRows] = await Promise.all([
    titlesById(db, `SELECT p.id, ${FROZEN_TITLE_COLUMNS_SQL} FROM entry_publications p WHERE p.id IN (SELECT value FROM json_each(?))`, ids("publicationId")),
    entryTitles(db, ids("entryId")),
    db.prepare("SELECT id, generation FROM site_versions WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids("siteVersionId"))).all<{ id: string; generation: number }>(),
  ]);
  const generations = new Map(generationRows.results.map((row) => [row.id, row.generation]));
  const sentences = [...new Set(shown.map(({ op, payload }) => describe(op, payload, publicationTitles, currentTitles, generations)))];
  return sentences.length === 1 ? sentences[0]! : `${sentences.length} changes`;
}

/** A listed site version, as the list endpoint reads it. */
export interface ListedVersion extends VersionRow {
  status: string;
  summary: string | null;
}

/**
 * Fills in and stores the summary of each version that went live and has none yet. A summary is
 * written once (only while the column is still empty), so later pruning never rewrites it.
 */
export async function fillSummaries<T extends ListedVersion>(db: D1Database, versions: T[]): Promise<T[]> {
  const missing = versions.filter((version) => version.summary === null && (version.status === "live" || version.status === "replaced"));
  if (!missing.length) return versions;
  const computed = new Map<string, string>();
  for (const version of missing) computed.set(version.id, await summarizeVersion(db, version));
  await db.batch([...computed].map(([id, summary]) => db.prepare("UPDATE site_versions SET summary = ? WHERE id = ? AND summary IS NULL").bind(summary, id)));
  return versions.map((version) => (computed.has(version.id) ? { ...version, summary: computed.get(version.id)! } : version));
}

/**
 * The people whose changes each version applied, in the order they made them. A version's changes run
 * from the version before it, by applied_seq: Make live gives a version a new generation, never a new
 * applied_seq. The oldest kept version has no version before it, so only its last change counts. A
 * scheduled publish runs with nobody signed in and belongs to the person who scheduled it.
 */
export async function versionAuthors(db: D1Database, versionIds: string[]): Promise<Map<string, string[]>> {
  const shownOp = `kind NOT IN (${[...SILENT_KINDS].map((kind) => `'${kind}'`).join(", ")})`;
  const { results } = await db
    .prepare(
      `WITH wanted AS (
         SELECT id, applied_seq AS last, COALESCE(
           (SELECT MAX(applied_seq) FROM site_versions earlier WHERE earlier.status IN ('live', 'replaced') AND earlier.applied_seq < version.applied_seq),
           (SELECT MAX(seq) - 1 FROM site_ops WHERE seq <= version.applied_seq AND ${shownOp})
         ) AS before
         FROM site_versions version WHERE id IN (SELECT value FROM json_each(?))
       )
       SELECT wanted.id, COALESCE(NULLIF(users.name, ''), users.email) AS person
       FROM wanted
       JOIN site_ops op ON op.seq > wanted.before AND op.seq <= wanted.last AND op.${shownOp}
       LEFT JOIN entry_publications publication ON op.kind = 'due_publish' AND publication.id = json_extract(op.payload_json, '$.publicationId')
       JOIN users ON users.id = COALESCE(op.created_by, publication.published_by)
       GROUP BY wanted.id, users.id ORDER BY MIN(op.seq)`,
    )
    .bind(JSON.stringify(versionIds))
    .all<{ id: string; person: string }>();
  const authors = new Map<string, string[]>();
  for (const { id, person } of results) authors.set(id, [...(authors.get(id) ?? []), person]);
  return authors;
}

const MENU_LOCATIONS = ["header", "footer"] as const;

export interface MenuChange {
  location: (typeof MENU_LOCATIONS)[number];
  /** When the version's menu was saved; null when an earlier Make live put it there. */
  savedAt: string | null;
}

/** The menus Make live changes, each with the date of the one it brings back. */
export async function changedMenus(db: D1Database, live: BuildInput, target: BuildInput): Promise<MenuChange[]> {
  const changed = MENU_LOCATIONS.filter((location) => JSON.stringify(live.menus[location]) !== JSON.stringify(target.menus[location]));
  const lastSet = db.prepare(
    `SELECT kind, created_at FROM site_ops WHERE seq <= ?1 AND (kind = 'make_live'
       OR (kind = 'menus' AND (json_extract(payload_json, '$.locations') IS NULL OR EXISTS (SELECT 1 FROM json_each(payload_json, '$.locations') WHERE value = ?2)))
       OR (kind = 'settings' AND json_type(payload_json, '$.menus.' || ?2) IS NOT NULL))
     ORDER BY seq DESC LIMIT 1`,
  );
  return Promise.all(
    changed.map(async (location) => {
      const op = await lastSet.bind(target.appliedSeq, location).first<{ kind: string; created_at: string }>();
      return { location, savedAt: op && op.kind !== "make_live" ? op.created_at : null };
    }),
  );
}

/** What Make live does to one entry: takes it off the site, brings it back, or gives it another text. */
export interface EntryChange {
  entryId: string;
  /** Its own address where it is shown. A project without a page of its own has one that answers nothing. */
  path: string;
  change: "goes" | "comes" | "text";
  /** The date of the text that comes back. */
  textFrom: string | null;
}

/** The entries that differ between two builds, told by the entry: one shown only in lists changes no address of its own. */
export function entryChanges(before: BuildInput["entries"], after: BuildInput["entries"]): EntryChange[] {
  const now = new Map(before.map((entry) => [entry.entryId, entry.publicationId]));
  const then = new Set(after.map((entry) => entry.entryId));
  const changes: EntryChange[] = before.filter((entry) => !then.has(entry.entryId)).map(({ entryId, path }) => ({ entryId, path, change: "goes", textFrom: null }));
  for (const { entryId, publicationId, path, updated_at } of after) {
    if (!now.has(entryId)) changes.push({ entryId, path, change: "comes", textFrom: null });
    else if (now.get(entryId) !== publicationId) changes.push({ entryId, path, change: "text", textFrom: updated_at });
  }
  return changes;
}

export interface VersionDiff {
  /** On the site after Make live but not now. */
  added: string[];
  /** On the site now but gone after Make live. */
  removed: string[];
  /** On the site in both, with different content or a different redirect. */
  changed: string[];
}

/** What a site version's list says about its addresses. */
type Addresses = Pick<VersionList, "paths" | "redirects">;

/**
 * The site as Make live would leave it, drawn by the build itself from what it would read, and nothing stored. `target`
 * is the older version's input without the entries in the trash. It is drawn as of the live version's build, so that a
 * date in a feed, for one, is no difference that Make live makes. `memory` spares it the files that are drawn already.
 */
export async function afterMakeLive(env: Env, target: BuildInput, liveList: VersionList | null, live: BuildInput | null, memory: DrawnMemory = emptyMemory()): Promise<Addresses> {
  const source = await readBuildSource(env, target);
  source.input.builtAt = live?.builtAt ?? source.input.builtAt;
  source.input.videosChangedAt = live?.videosChangedAt;
  const drawn = await drawSite({ source, loadAsset: assetLoader(env), memory, objects: keysOnly(OBJECT_PREFIX) });
  const paths: Addresses["paths"] = {};
  for (const [path, object] of Object.entries(drawn!.paths)) {
    const now = liveList?.paths[path];
    // A retired name has a number after the hash of the same content.
    paths[path] = now?.key.startsWith(`${object.key}.`) ? { ...object, key: now.key } : object;
  }
  return { paths, redirects: drawn!.redirects };
}

/** What making `target` live changes compared with `live`; with no live version every path is added. */
export function diffVersionLists(live: Addresses | null, target: Addresses): VersionDiff {
  const shape = (list: Addresses | null): Map<string, string> => {
    const out = new Map<string, string>();
    if (!list) return out;
    for (const [path, object] of Object.entries(list.paths)) if (!path.startsWith(THEME_FILE_PREFIX)) out.set(path, `object:${object.key}`);
    for (const [path, redirect] of Object.entries(list.redirects)) out.set(path, `redirect:${redirect.code}:${redirect.to}`);
    return out;
  };
  const before = shape(live);
  const after = shape(target);
  const diff: VersionDiff = { added: [], removed: [], changed: [] };
  for (const [path, value] of after) {
    const now = before.get(path);
    if (now === undefined) diff.added.push(path);
    else if (now !== value) diff.changed.push(path);
  }
  for (const path of before.keys()) if (!after.has(path)) diff.removed.push(path);
  for (const list of Object.values(diff)) list.sort();
  return diff;
}
