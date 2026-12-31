// One site version's build: read the published state in one D1 read transaction, store it as the
// build input, draw what is new (draw.ts), upload it and write the list. R2 answers a write once
// the object can be read everywhere, so none is asked for again. Switching the pointer is separate
// (publisher.ts), so a failure here leaves the live site alone.

import { catalogKeys, type Change } from "./catalog";
import { type Row } from "./blocks";
import { packsFor, type Design } from "./snapshot";
import { livePointer } from "./pointer";
import { ADDRESS_KEY } from "../db/site-state";
import { DEFAULT_SETTINGS, type SettingsGroups, type SettingsGroup } from "../db/settings";
import { sha256Hex } from "../lib/crypto";
import { isHolder } from "../lib/term-slugs";
import { nowIso } from "../lib/time";
import { type BuildInput, type MediaInfo, type PublicationData, type PublicSettings, publicEmailSettings, publicIntegrationSettings, type StoredComment } from "../render/input";
import type { AssetLoader, PreviewSource } from "../render/site";
import type { MenuLink } from "../render/types";
import { PUBLISH } from "../config";
import { drawSite, keysOnly, type BuildSource, type DrawnSite, type ObjectStore } from "./draw";
import { emptyMemory, type DrawnFiles } from "./drawn";
import type { SiteOp } from "./ops";
import { applyKeptByMakeLive, CUSTOM_REDIRECT_PREFIX, KEPT_BY_MAKE_LIVE_SQL, MAKE_LIVE_CLEARS, makeLiveState, ORDER_KEY, type PublishedSettings, RESTORED_FONTS_KEY, WATERMARK_KEY } from "./state";
import { authorSlugs, PROFILE_COLUMNS, type ProfileRow, type StoredProfile, storedProfile } from "../content/profiles";
import { type FontStyle, keyForFontSource, type UploadedFont } from "../fonts/fonts";
import { loaderKeyForSource } from "../theme-upload/load";
import { buildInputKey, isVersionIndex, OBJECT_PREFIX, splitRoutes, versionListKey, type RouteFile, type StoredVersionList, type VersionIndex, type VersionList } from "./version";

const PUBLIC_GROUPS = ["general", "reading", "seo", "appearance"] as const;

interface StateRow {
  key: string;
  value_json: string;
}

interface MediaRow {
  id: string;
  r2_key: string;
  alt: string;
  width: number | null;
  height: number | null;
  variants_json: string;
  mime: string;
}

function adminSettings(rows: StateRow[]): SettingsGroups {
  const stored = new Map(rows.map((row) => [row.key, JSON.parse(row.value_json) as object]));
  const all = {} as Record<SettingsGroup, unknown>;
  for (const group of Object.keys(DEFAULT_SETTINGS) as SettingsGroup[]) all[group] = { ...DEFAULT_SETTINGS[group], ...(stored.get(group) ?? {}) };
  return all as SettingsGroups;
}

const pickPublic = (settings: SettingsGroups): PublicSettings => ({
  ...(Object.fromEntries(PUBLIC_GROUPS.map((group) => [group, settings[group]])) as Pick<SettingsGroups, (typeof PUBLIC_GROUPS)[number]>),
  ...publicExtras(settings),
});

/** The public parts of the email and integrations groups, and the privacy group, which is all public. */
const publicExtras = (settings: SettingsGroups): Pick<PublicSettings, "email" | "integrations" | "privacy"> => ({ email: publicEmailSettings(settings.email), integrations: publicIntegrationSettings(settings.integrations), privacy: settings.privacy });

/**
 * Public settings published before the forms named their checks, or whose AI model runs them, carry
 * no `checks` or `aiProvider`; they take the admin's current choices, which are what actually check
 * the forms, until the next save publishes them.
 */
function withFormChecks(settings: PublicSettings, admin: SettingsGroups): PublicSettings {
  const published = settings.integrations;
  if (!published || (published.checks && published.aiProvider)) return settings;
  const { checks, aiProvider } = publicIntegrationSettings(admin.integrations);
  return { ...settings, integrations: { ...published, checks: published.checks ?? checks, aiProvider: published.aiProvider ?? aiProvider } };
}

interface CommentRow {
  id: string;
  entry_id: string;
  parent_id: string | null;
  name: string;
  body: string;
  by_user: number;
  created_at: string;
  deleted: number;
}

const toStoredComment = (row: CommentRow): StoredComment => ({ id: row.id, entryId: row.entry_id, parentId: row.parent_id, name: row.name, body: row.body, byUser: row.by_user === 1, createdAt: row.created_at, deleted: row.deleted === 1 });

/** The public profiles of the people who wrote published entries; nobody else's profile reaches the build input. */
function authorProfiles(rows: ProfileRow[], entries: readonly PublicationData[]): Record<string, StoredProfile> {
  const writers = new Set(entries.flatMap((entry) => (entry.author_id ? [entry.author_id] : [])));
  const slugs = authorSlugs(rows);
  return Object.fromEntries(rows.filter((row) => writers.has(row.id)).map((row) => [row.id, storedProfile(row, slugs.get(row.id) ?? row.id)]));
}

/**
 * Reads everything the site version shows in one batch, which D1 runs as one transaction. Until the
 * first settings or menus operation is applied, the admin's copies are what visitors get.
 *
 * With `goingBackTo`, an older version's input, it is what the build after Make live would read. Nothing is written.
 */
export const readBuildInput = (env: Env, goingBackTo: BuildInput | null = null): Promise<BuildInput> => readInput(env, goingBackTo, null);

/** Texts per statement when they are read apart from their entries. */
const TEXTS_AT_ONCE = 50;

const readTexts = (db: D1Database, publicationIds: readonly string[]): D1PreparedStatement =>
  db.prepare("SELECT id, json_extract(data_json, '$.body_json') AS text FROM entry_publications WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(publicationIds));

/**
 * The build input for a site version, with the texts left where they are until a batch of pages needs them. A published
 * copy never changes, so a text read later still belongs to this input, and everything that can change is read at once here.
 */
export async function readBuildSource(env: Env, goingBackTo: BuildInput | null = null, selected?: string[]): Promise<BuildSource> {
  const texts = new Map<string, string>();
  const missing = new Set<string>();
  const sizes = new Map<string, number>();
  const textOf: TextOf = (publicationId) => {
    const text = texts.get(publicationId);
    if (text === undefined) missing.add(publicationId);
    return text ?? "";
  };
  return {
    input: await readInput(env, goingBackTo, { textOf, sizes }, selected),
    sizeOf: (publicationId) => sizes.get(publicationId) ?? 0,
    hasText: (publicationId) => texts.has(publicationId),
    async read(publicationIds) {
      const asked = publicationIds.filter((id) => !texts.has(id));
      for (let from = 0; from < asked.length; from += TEXTS_AT_ONCE) {
        const part = asked.slice(from, from + TEXTS_AT_ONCE);
        const { results } = await readTexts(env.DB, part).all<{ id: string; text: string | null }>();
        const read = new Map(results.map((row) => [row.id, row.text ?? ""]));
        // A site version is not built without the text of one of its entries.
        for (const id of part) if (!read.has(id)) throw new Error(`The published copy ${id} is missing.`);
        for (const [id, text] of read) texts.set(id, text);
      }
    },
    takeMissing() {
      const asked = [...missing];
      missing.clear();
      return asked;
    },
    release: () => texts.clear(),
  };
}

/**
 * The build input for a preview: everything but the entries' texts and their comments, which are read for the entries
 * the page shows. A published copy never changes, so a text read a moment later is the one that belongs to it.
 * `draftOf` is the entry whose draft is drawn: the draft brings its own text, so its comments are read at once.
 */
export async function readPreviewInput(env: Env, draftOf: string | null = null): Promise<PreviewSource> {
  const texts = new Map<string, string>();
  const missing = new Map<string, string>();
  const textOf: TextOf = (publicationId, entryId) => {
    const text = texts.get(publicationId);
    if (text === undefined) missing.set(publicationId, entryId);
    return text ?? "";
  };
  const input = await readInput(env, null, { textOf, commentsOf: draftOf });
  const comments = (input.comments ??= []);
  return {
    input,
    textsRead: () => texts.size,
    async readMissing() {
      const asked = [...missing];
      missing.clear();
      for (let from = 0; from < asked.length; from += TEXTS_AT_ONCE) {
        const part = asked.slice(from, from + TEXTS_AT_ONCE);
        const [bodies, found] = await env.DB.batch<Record<string, unknown>>([
          readTexts(env.DB, part.map(([id]) => id)),
          env.DB.prepare(shownCommentsSql("SELECT value FROM json_each(?)")).bind(JSON.stringify(part.map(([, entryId]) => entryId))),
        ]);
        const read = new Map(((bodies?.results ?? []) as { id: string; text: string | null }[]).map((row) => [row.id, row.text ?? ""]));
        // A copy deleted since the first read counts as empty, so the drawing ends.
        for (const [id] of part) texts.set(id, read.get(id) ?? "");
        comments.push(...((found?.results ?? []) as unknown as CommentRow[]).map(toStoredComment));
      }
      return asked.length > 0;
    },
  };
}

/** What the site's stylesheets are made from, read without any entry. */
export async function readStyleInput(env: Env): Promise<Pick<BuildInput, "settings" | "fonts">> {
  const [state, settings, fonts] = await env.DB.batch([
    env.DB.prepare("SELECT key, value_json FROM published_state WHERE key IN ('settings', ?)").bind(RESTORED_FONTS_KEY),
    env.DB.prepare(SETTINGS_SQL),
    env.DB.prepare(FONTS_SQL),
  ]);
  const published = new Map(((state?.results ?? []) as StateRow[]).map((row) => [row.key, JSON.parse(row.value_json) as unknown]));
  return {
    settings: shownSettings(published.get("settings") as PublishedSettings | undefined, adminSettings((settings?.results ?? []) as StateRow[])),
    fonts: buildFonts(published.get(RESTORED_FONTS_KEY) as UploadedFont[] | undefined, (fonts?.results ?? []) as FontRow[]),
  };
}

const SETTINGS_SQL = "SELECT key, value_json FROM settings";
const FONTS_SQL = "SELECT id, family, styles_json, bytes FROM fonts ORDER BY family";

/** Groups published after the public copy was first written read the admin's copy until their first save. */
const shownSettings = (published: PublishedSettings | undefined, admin: SettingsGroups): PublicSettings => (published ? withFormChecks({ ...publicExtras(admin), ...published.settings }, admin) : pickPublic(admin));

/** The comments visitors see on the entries that `entries` selects. A deleted comment's name and text are blanked here too, so they never reach the build input. */
const shownCommentsSql = (entries: string): string =>
  `SELECT id, entry_id, parent_id, CASE WHEN status = 'deleted' THEN '' ELSE name END AS name, CASE WHEN status = 'deleted' THEN '' ELSE body END AS body, user_id IS NOT NULL AS by_user, created_at, status = 'deleted' AS deleted FROM comments WHERE status IN ('approved', 'deleted') AND entry_id IN (${entries}) ORDER BY created_at, id`;

/** The entry's text where the input leaves it out: asked for by published copy and entry. */
type TextOf = (publicationId: string, entryId: string) => string;

interface LeftOut {
  textOf: TextOf;
  /** Reads the comments of this entry alone, or of none; left out, every comment is read. */
  commentsOf?: string | null;
  /** Filled with each published copy's length. */
  sizes?: Map<string, number>;
}

/** A new upload belongs to the working copy until its next publication. */
export async function draftMedia(db: D1Database, entry: string, cover: string | null) {
  const rows = await db.prepare(`SELECT id, r2_key, alt, width, height, variants_json, mime FROM media
    WHERE trashed_at IS NULL AND id IN (SELECT ? UNION SELECT media_id FROM media_refs WHERE ref_kind='working' AND ref_id=?)`)
    .bind(cover, entry).all<MediaRow>();
  return Object.fromEntries(rows.results.map((row) => [row.id, mediaItem(row)]));
}

const mediaItem = (row: MediaRow): MediaInfo => ({ id: row.id, url: `/${row.r2_key}`, alt: row.alt, width: row.width, height: row.height, variants: JSON.parse(row.variants_json) as number[], mime: row.mime });

export async function readInput(env: Env, goingBackTo: BuildInput | null, leftOut: LeftOut | null, selected?: string[]): Promise<BuildInput> {
  const db = env.DB;
  const commentsOf = leftOut?.commentsOf;
  const listOf = (ids: string[] | undefined, published: string) => ({ sql: ids ? "SELECT value FROM json_each(?)" : published, binds: ids ? [JSON.stringify(ids)] : [] });
  const selection = selected ? "SELECT 'entry:' || value FROM json_each(?)" : "";
  const shownEntries = selected ? { sql: "SELECT value FROM json_each(?)", binds: [JSON.stringify(selected)] } : listOf(goingBackTo?.entries.map((entry) => entry.entryId), "SELECT substr(key, 7) FROM published_state WHERE key LIKE 'entry:%'");
  const shownCopies = selected ? { sql: `SELECT json_extract(value_json, '$') FROM published_state WHERE key IN (${selection})`, binds: shownEntries.binds } : listOf(goingBackTo?.entries.map((entry) => entry.publicationId), "SELECT json_extract(value_json, '$') FROM published_state WHERE key LIKE 'entry:%'");
  const [state, publications, media, settings, menus, comments, people, fonts, scriptThemes, codedTags, address, waiting] = await db.batch([
    selected ? db.prepare(`SELECT key, value_json FROM published_state WHERE key IN ('settings','menus',?,?,?)
      UNION ALL SELECT key,value_json FROM published_state WHERE key >= 'redirect:' AND key < 'redirect;' AND value_json IN (SELECT json_quote(value) FROM json_each(?))`)
      .bind(ORDER_KEY, WATERMARK_KEY, RESTORED_FONTS_KEY, JSON.stringify(selected)) : db.prepare("SELECT key, value_json FROM published_state"),
    // An entry's author never changes (docs/design.md, "Data model"), so publications from before
    // author_id existed take it from the entry.
    db.prepare(`SELECT p.id, ${leftOut ? "json_remove(p.data_json, '$.body_json')" : "p.data_json"} AS data_json, length(p.data_json) AS size, e.created_by FROM entry_publications p LEFT JOIN entries e ON e.id = p.entry_id WHERE p.id IN (${shownCopies.sql})`).bind(...shownCopies.binds),
    selected
      ? db.prepare(`SELECT id, r2_key, alt, width, height, variants_json, mime FROM media WHERE trashed_at IS NULL AND id IN
        (SELECT media_id FROM media_refs WHERE ref_kind = 'publication' AND ref_id IN (${shownCopies.sql})
         UNION SELECT photo_media_id FROM users WHERE photo_media_id IS NOT NULL
         UNION SELECT json_extract(value_json,'$.settings.general.iconMediaId') FROM published_state WHERE key='settings'
         UNION SELECT json_extract(value_json,'$.settings.seo.shareImageMediaId') FROM published_state WHERE key='settings')`).bind(...shownCopies.binds)
      : db.prepare("SELECT id, r2_key, alt, width, height, variants_json, mime FROM media WHERE trashed_at IS NULL"),
    db.prepare(SETTINGS_SQL),
    db.prepare("SELECT location, items_json FROM menus"),
    db.prepare(shownCommentsSql(commentsOf === undefined ? shownEntries.sql : "SELECT ?")).bind(...(commentsOf === undefined ? shownEntries.binds : [commentsOf])),
    // Everyone's slug is worked out together, so the build reads every profile and keeps only the authors'.
    db.prepare(`SELECT ${PROFILE_COLUMNS} FROM users`),
    db.prepare(FONTS_SQL),
    // An uploaded theme's scripts load only while its switch is on; turning it off takes them off the next build.
    db.prepare("SELECT id FROM uploaded_themes WHERE scripts_enabled = 1 ORDER BY id"),
    // The tags whose plain slug may not spell their name; the rest need no look-up (src/lib/term-slugs.ts).
    db.prepare("SELECT slug, name FROM terms WHERE kind = 'tag' AND (name GLOB '*[^ -~]*' OR name GLOB '*[+#]*' OR slug = 'untitled')"),
    db.prepare("SELECT value FROM site_state WHERE key = ?").bind(ADDRESS_KEY),
    ...(goingBackTo ? [db.prepare(KEPT_BY_MAKE_LIVE_SQL)] : []),
  ]);
  const stateRows = (state?.results ?? []) as StateRow[];
  const stateMap = new Map(stateRows.map((row) => [row.key, JSON.parse(row.value_json) as unknown]));
  if (goingBackTo) {
    applyKeptByMakeLive(stateMap, ((waiting?.results ?? []) as { payload_json: string }[]).map((row) => JSON.parse(row.payload_json) as SiteOp));
    for (const key of [...stateMap.keys()]) if (MAKE_LIVE_CLEARS.some((prefix) => key.startsWith(prefix))) stateMap.delete(key);
    for (const [key, value] of makeLiveState(goingBackTo, stateMap.get("settings") as PublishedSettings | undefined)) stateMap.set(key, value);
  }
  const recordsUnder = (prefix: string) => [...stateMap].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ from: key.slice(prefix.length), value: value as string }));
  const admin = adminSettings((settings?.results ?? []) as StateRow[]);
  const publishedSettings = stateMap.get("settings") as PublishedSettings | undefined;
  const menuRows = (menus?.results ?? []) as { location: string; items_json: string }[];
  const adminMenus = { header: [] as MenuLink[], footer: [] as MenuLink[] };
  for (const row of menuRows) if (row.location === "header" || row.location === "footer") adminMenus[row.location] = JSON.parse(row.items_json) as MenuLink[];

  const positions = (stateMap.get(ORDER_KEY) as Record<string, number> | undefined) ?? {};
  const entries = ((publications?.results ?? []) as { id: string; data_json: string; size: number; created_by: string | null }[]).map((row) => {
    const data = JSON.parse(row.data_json) as PublicationData;
    const authorId = data.author_id ?? row.created_by;
    const entry = { ...data, menu_order: positions[data.entryId] ?? data.menu_order, ...(authorId ? { author_id: authorId } : {}), publicationId: row.id };
    leftOut?.sizes?.set(row.id, row.size);
    // Not enumerable, so the stored build input has no texts: it names the published copies, which keep them.
    return leftOut ? Object.defineProperty(entry, "body_json", { get: () => leftOut.textOf(row.id, data.entryId), enumerable: false }) : entry;
  });
  const mediaMap: Record<string, MediaInfo> = {};
  for (const row of (media?.results ?? []) as MediaRow[]) {
    mediaMap[row.id] = mediaItem(row);
  }
  return {
    appliedSeq: Number(stateMap.get(WATERMARK_KEY) ?? 0),
    builtAt: nowIso(),
    origin: (address?.results as { value: string }[] | undefined)?.[0]?.value ?? env.SITE_ORIGIN ?? (await livePointer(env)).origin,
    adminPath: publishedSettings?.adminPath ?? admin.security.adminPath,
    settings: shownSettings(publishedSettings, admin),
    menus: (stateMap.get("menus") as BuildInput["menus"] | undefined) ?? adminMenus,
    entries,
    authors: authorProfiles((people?.results ?? []) as ProfileRow[], entries),
    media: mediaMap,
    redirects: recordsUnder("redirect:").map(({ from, value }) => ({ from, entryId: value })),
    customRedirects: recordsUnder(CUSTOM_REDIRECT_PREFIX).map(({ from, value }) => ({ from, to: value })),
    heldTagSlugs: Object.fromEntries(((codedTags?.results ?? []) as { slug: string; name: string }[]).filter(isHolder).map((row) => [row.slug, row.name] as const)),
    comments: ((comments?.results ?? []) as CommentRow[]).map(toStoredComment),
    turnstileSiteKey: env.TURNSTILE_SITE_KEY,
    fonts: buildFonts(stateMap.get(RESTORED_FONTS_KEY) as UploadedFont[] | undefined, (fonts?.results ?? []) as FontRow[]),
    uploadedThemeScripts: ((scriptThemes?.results ?? []) as { id: string }[]).map((row) => row.id),
  };
}

/**
 * The uploaded fonts a build can draw. After Make live the restored version's own fonts come first, so
 * its settings get the files it was built with even when a family was removed or uploaded again since;
 * the fonts uploaded later follow, for the admin's previews of the current choices.
 */
function buildFonts(restored: UploadedFont[] | undefined, rows: FontRow[]): UploadedFont[] {
  const current = rows.map((row): UploadedFont => ({ id: row.id, family: row.family, styles: JSON.parse(row.styles_json) as FontStyle[], bytes: row.bytes }));
  if (!restored) return current;
  const restoredFamilies = new Set(restored.map((font) => font.family.toLowerCase()));
  return [...restored, ...current.filter((font) => !restoredFamilies.has(font.family.toLowerCase()))];
}

interface FontRow {
  id: string;
  family: string;
  styles_json: string;
  bytes: number;
}

/** Picks the object key for content; a retired name (see the Publisher's clean-up) gets a fresh one. */
export type ObjectNamer = (hash: string) => string;

function joined(chunks: Iterable<Uint8Array>, length: number): Uint8Array {
  const whole = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return whole;
}

/** A long file up to this size is put together in memory; a longer one is sent as a stream. */
const WHOLE_FILE_BYTES = 4 * 1024 * 1024;

/**
 * The site's objects in R2, each stored under a name from its content and once. `inStorage` says which are there already.
 * Two paths with the same content wait for the same write, so neither is remembered as stored before it is.
 */
export function objectStore(env: Env, namer: ObjectNamer, inStorage: (key: string) => boolean): ObjectStore {
  const stored = new Map<string, Promise<unknown>>();
  const once = async (hash: string, write: (key: string) => Promise<unknown>): Promise<string> => {
    const key = `${OBJECT_PREFIX}${namer(hash)}`;
    if (!stored.has(key)) stored.set(key, inStorage(key) ? Promise.resolve() : write(key));
    await stored.get(key);
    return key;
  };
  return {
    put: async (bytes, contentType) => once(await sha256Hex(bytes), (key) => env.MEDIA.put(key, bytes, { httpMetadata: { contentType } })),
    putParts: (hash, chunks, length, contentType) =>
      once(hash, async (key) => {
        if (length <= WHOLE_FILE_BYTES) return env.MEDIA.put(key, joined(chunks(), length), { httpMetadata: { contentType } });
        // R2 takes a stream only when it knows its length.
        const { readable, writable } = new FixedLengthStream(length);
        const send = async () => {
          const writer = writable.getWriter();
          for (const chunk of chunks()) await writer.write(chunk);
          await writer.close();
        };
        await Promise.all([send(), env.MEDIA.put(key, readable, { httpMetadata: { contentType } })]);
      }),
  };
}

/** Every object key a list uses, its route files included. Clean-up marks these; a build skips uploading them. */
export const listedKeys = (list: VersionList): string[] => [...catalogKeys(list.content?.catalog), ...(list.design?.directory ? [list.design.directory] : []), ...Object.values(list.paths).filter((object) => object.key !== "render").map((object) => object.key), ...(list.content?.parts.map((p) => p.key) ?? []), ...(list.content ? [list.content.context] : []), list.notFound.key, ...(list.routeFiles ?? [])];

/** Stores a drawn site version's input and list. Route files go up before the index that names them, so a reader never finds a name with no object. */
export async function storeVersion(env: Env, versionId: string, input: BuildInput, { paths, redirects, notFound, content, design }: DrawnSite, objects: ObjectStore, memory: Pick<DrawnFiles, "keepKey"> | null, checkRunner: () => void): Promise<VersionList> {
  const asJson = { httpMetadata: { contentType: "application/json" } };
  if (design?.directory) {
    design = { ...design, changes: undefined };
    if (content) content = { ...content, catalog: undefined };
  }
  await env.MEDIA.put(buildInputKey(versionId), JSON.stringify(design?.directory ? { ...input, directory: design.directory } : input), asJson);
  checkRunner();
  const routes: VersionIndex["routes"] = [];
  for (const { first, file } of splitRoutes(paths, redirects, PUBLISH.routeFilePaths)) {
    const key = await objects.put(new TextEncoder().encode(JSON.stringify(file)), "application/json");
    memory?.keepKey(`object:${key}`, key);
    routes.push({ first, key });
    checkRunner();
  }
  await env.MEDIA.put(versionListKey(versionId), JSON.stringify({ id: versionId, routes, notFound, content, design } satisfies VersionIndex), asJson);
  checkRunner();
  return { id: versionId, paths, redirects, notFound, content, design, routeFiles: routes.map((route) => route.key) };
}

export async function directory(env: Env, key: string) {
  const object = await env.MEDIA.get(key);
  if (!object) throw new Error("Missing collection directory");
  return object.json<import("./catalog").Catalog>();
}

/** What `site/versions/<id>.json` holds: an index of route files, or a whole list written before them. */
export async function readStoredList(env: Env, versionId: string): Promise<StoredVersionList | null> {
  const object = await env.MEDIA.get(versionListKey(versionId));
  if (!object) return null;
  const stored = await object.json<StoredVersionList | { contentId: string; design: Design }>();
  if (!("contentId" in stored) && !isVersionIndex(stored)) return stored;
  const design = stored.design;
  const [index, catalog] = await Promise.all([
    "contentId" in stored ? env.MEDIA.get(versionListKey(stored.contentId)).then((base) => base?.json<VersionIndex>()) : stored,
    design?.directory ? directory(env, design.directory) : design?.changes,
  ]);
  if (!index?.routes) return null;
  if (design && catalog) design.changes = catalog;
  const content = catalog && index.content ? { ...index.content, catalog, context: catalog.updated ?? index.content.context } : index.content;
  return { ...index, id: versionId, content, design };
}

/** One route file. A missing one is an error: the index naming it was written only after it was. */
export async function readRouteFile(env: Env, key: string): Promise<RouteFile> {
  const object = await env.MEDIA.get(key);
  if (!object) throw new Error(`Route file ${key} is missing.`);
  return (await object.json()) as RouteFile;
}

const ROUTE_READS_AT_ONCE = 8;

/** A site version's whole list, every route file loaded. Used to compare site versions and to clean up. */
export async function readVersionList(env: Env, versionId: string): Promise<VersionList | null> {
  const stored = await readStoredList(env, versionId);
  if (!stored || !isVersionIndex(stored)) return stored;
  const list: VersionList = { id: stored.id, paths: {}, redirects: {}, notFound: stored.notFound, content: stored.content, design: stored.design, routeFiles: stored.routes.map((route) => route.key) };
  // Batches of ROUTE_READS_AT_ONCE keep a large site's reads quick without holding many R2 bodies open at once.
  for (let start = 0; start < stored.routes.length; start += ROUTE_READS_AT_ONCE) {
    const files = await Promise.all(stored.routes.slice(start, start + ROUTE_READS_AT_ONCE).map((route) => readRouteFile(env, route.key)));
    // Merged in index order, so the result is the same as reading the files one by one.
    for (const file of files) {
      Object.assign(list.paths, file.paths);
      Object.assign(list.redirects, file.redirects);
    }
  }
  if (list.design) Object.assign(list.paths, list.design.assets);
  return list;
}

/** Explicit comparisons need the hashes of the pages visitors see, including
 * later edits. Storage reclamation always uses the physical list above. */
export async function comparableList(env: Env, id: string, frozen: BuildInput) {
  const list = await readVersionList(env, id);
  if (!list?.design || !list.content) return list;
  const input = { ...frozen };
  const ids = new Set(input.entries.filter((e) => e.body_json === undefined).map((e) => e.entryId));
  const packs = await packsFor(list.content, ids, async <T extends object>(key: string) => {
    const row = await env.MEDIA.get(key);
    if (!row) throw new Error("Missing content during comparison");
    return row.json<T>();
  });
  const full = new Map(packs.flatMap((p) => p.entries.map((e) => [e.entryId, e] as const)));
  input.entries = input.entries.map((e) => full.get(e.entryId) ?? e);
  const source: BuildSource = { input, sizeOf: () => 0, hasText: () => true, read: async () => {}, takeMissing: () => [], release: () => {} };
  const rendered = await drawSite({ source, loadAsset: assetLoader(env), objects: keysOnly(OBJECT_PREFIX), memory: emptyMemory() });
  if (!rendered) throw new Error("Unable to compare this release");
  return { ...rendered, id };
}

export async function readStoredInput(env: Env, versionId: string): Promise<BuildInput | null> {
  const object = await env.MEDIA.get(buildInputKey(versionId));
  if (!object) return null;
  const stored = await object.json<BuildInput | { contentId: string; overrides: Design["input"] }>();
  const ref = (stored as { directory?: string }).directory;
  const catalog = ref ? await directory(env, ref) : undefined;
  const base = "contentId" in stored ? await env.MEDIA.get(buildInputKey(stored.contentId)) : null;
  if ("contentId" in stored && !base) return null;
  const input = "contentId" in stored ? { ...await base!.json<BuildInput>(), ...stored.overrides } : stored;
  if (!catalog) return input;
  const entries = new Map(input.entries.map((entry) => [entry.entryId, entry]));
  const comments = new Map<string, NonNullable<BuildInput["comments"]>>();
  for (const row of input.comments ?? []) {
    const list = comments.get(row.entryId) ?? [];
    list.push(row);
    comments.set(row.entryId, list);
  }
  for (const leaf of catalog.copies) {
    const object = await env.MEDIA.get(leaf.key);
    if (!object) throw new Error("Missing version data");
    for (const [id, { pack }] of await object.json<Row<Change>[]>()) {
      entries.delete(id);
      comments.delete(id);
      const entry = pack?.entries[0];
      if (!pack || !entry) continue;
      entries.set(id, entry);
      comments.set(id, pack.comments ?? []);
      Object.assign(input.authors ??= {}, pack.authors);
      Object.assign(input.media, pack.media);
    }
  }
  input.entries = [...entries.values()];
  input.comments = [...comments.values()].flat();
  const redirects = new Map(input.redirects.map((r) => [r.from, r.entryId]));
  for (const leaf of catalog.routes) {
    const object = await env.MEDIA.get(leaf.key);
    if (!object) throw new Error("Missing route changes");
    for (const [path, change] of await object.json<Row<{ redirect?: string }>[]>()) {
      if (change.redirect) redirects.set(path, change.redirect);
      else redirects.delete(path);
    }
  }
  input.redirects = [...redirects].map(([from, entryId]) => ({ from, entryId }));
  return input;
}

/** Reads Kaku's static files (theme fonts) through the assets binding, and uploaded fonts and themes from R2. */
export const assetLoader =
  (env: Env): AssetLoader =>
  async (source) => {
    const uploaded = keyForFontSource(source) ?? loaderKeyForSource(source);
    if (uploaded) {
      const object = await env.MEDIA.get(uploaded);
      return object ? new Uint8Array(await object.arrayBuffer()) : null;
    }
    const response = await env.ASSETS.fetch(new Request(`https://assets.invalid${source}`));
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  };
