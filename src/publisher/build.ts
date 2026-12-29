// One site version's build: read the published state in one D1 read transaction, store it as the
// build input, render, upload the objects that are new and write the list. R2 answers a write once
// the object can be read everywhere, so none is asked for again. Switching the pointer is separate
// (publisher.ts), so a failure here leaves the live site alone.

import { DEFAULT_SETTINGS, type SettingsGroups, type SettingsGroup } from "../db/settings";
import { sha256Hex } from "../lib/crypto";
import { isHolder } from "../lib/term-slugs";
import { nowIso } from "../lib/time";
import { type BuildInput, type MediaInfo, type PublicationData, type PublicSettings, publicEmailSettings, publicIntegrationSettings, type StoredComment } from "../render/input";
import { renderSite, type AssetLoader, type RenderedFile } from "../render/site";
import type { MenuLink } from "../render/types";
import { PUBLISH } from "../config";
import type { SiteOp } from "./ops";
import { applyKeptByMakeLive, CUSTOM_REDIRECT_PREFIX, KEPT_BY_MAKE_LIVE_SQL, MAKE_LIVE_CLEARS, makeLiveState, ORDER_KEY, type PublishedSettings, RESTORED_FONTS_KEY, WATERMARK_KEY } from "./state";
import { authorSlugs, PROFILE_COLUMNS, type ProfileRow, type StoredProfile, storedProfile } from "../content/profiles";
import { type FontStyle, keyForFontSource, type UploadedFont } from "../fonts/fonts";
import { loaderKeyForSource } from "../theme-upload/load";
import { buildInputKey, isVersionIndex, OBJECT_PREFIX, splitRoutes, versionListKey, type ListedObject, type RouteFile, type StoredVersionList, type VersionIndex, type VersionList } from "./version";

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
export async function readBuildInput(env: Env, goingBackTo: BuildInput | null = null): Promise<BuildInput> {
  const db = env.DB;
  const listOf = (ids: string[] | undefined, published: string) => ({ sql: ids ? "SELECT value FROM json_each(?)" : published, binds: ids ? [JSON.stringify(ids)] : [] });
  const shownCopies = listOf(goingBackTo?.entries.map((entry) => entry.publicationId), "SELECT json_extract(value_json, '$') FROM published_state WHERE key LIKE 'entry:%'");
  const shownEntries = listOf(goingBackTo?.entries.map((entry) => entry.entryId), "SELECT substr(key, 7) FROM published_state WHERE key LIKE 'entry:%'");
  const [state, publications, media, settings, menus, comments, people, fonts, scriptThemes, codedTags, waiting] = await db.batch([
    db.prepare("SELECT key, value_json FROM published_state"),
    // An entry's author never changes (docs/design.md, "Data model"), so publications from before
    // author_id existed take it from the entry.
    db.prepare(`SELECT p.id, p.data_json, e.created_by FROM entry_publications p LEFT JOIN entries e ON e.id = p.entry_id WHERE p.id IN (${shownCopies.sql})`).bind(...shownCopies.binds),
    db.prepare("SELECT id, r2_key, alt, width, height, variants_json, mime FROM media WHERE trashed_at IS NULL"),
    db.prepare("SELECT key, value_json FROM settings"),
    db.prepare("SELECT location, items_json FROM menus"),
    // A deleted comment's name and text are blanked here too, so they never reach the build input.
    db.prepare(
      `SELECT id, entry_id, parent_id, CASE WHEN status = 'deleted' THEN '' ELSE name END AS name, CASE WHEN status = 'deleted' THEN '' ELSE body END AS body, user_id IS NOT NULL AS by_user, created_at, status = 'deleted' AS deleted FROM comments WHERE status IN ('approved', 'deleted') AND entry_id IN (${shownEntries.sql}) ORDER BY created_at, id`,
    ).bind(...shownEntries.binds),
    // Everyone's slug is worked out together, so the build reads every profile and keeps only the authors'.
    db.prepare(`SELECT ${PROFILE_COLUMNS} FROM users`),
    db.prepare("SELECT id, family, styles_json, bytes FROM fonts ORDER BY family"),
    // An uploaded theme's scripts load only while its switch is on; turning it off takes them off the next build.
    db.prepare("SELECT id FROM uploaded_themes WHERE scripts_enabled = 1 ORDER BY id"),
    // The tags whose plain slug may not spell their name; the rest need no look-up (src/lib/term-slugs.ts).
    db.prepare("SELECT slug, name FROM terms WHERE kind = 'tag' AND (name GLOB '*[^ -~]*' OR name GLOB '*[+#]*' OR slug = 'untitled')"),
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
  const entries = ((publications?.results ?? []) as { id: string; data_json: string; created_by: string | null }[]).map((row) => {
    const data = JSON.parse(row.data_json) as PublicationData;
    const authorId = data.author_id ?? row.created_by;
    return { ...data, menu_order: positions[data.entryId] ?? data.menu_order, ...(authorId ? { author_id: authorId } : {}), publicationId: row.id };
  });
  const mediaMap: Record<string, MediaInfo> = {};
  for (const row of (media?.results ?? []) as MediaRow[]) {
    mediaMap[row.id] = { id: row.id, url: `/${row.r2_key}`, alt: row.alt, width: row.width, height: row.height, variants: JSON.parse(row.variants_json) as number[], mime: row.mime };
  }
  return {
    appliedSeq: Number(stateMap.get(WATERMARK_KEY) ?? 0),
    builtAt: nowIso(),
    origin: env.SITE_ORIGIN,
    adminPath: publishedSettings?.adminPath ?? admin.security.adminPath,
    // Groups published after the public copy was first written read the admin's copy until their first save.
    settings: publishedSettings ? withFormChecks({ ...publicExtras(admin), ...publishedSettings.settings }, admin) : pickPublic(admin),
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

export interface BuiltVersion {
  list: VersionList;
  /** Object keys this site version uses for the first time. */
  newKeys: string[];
}

/** Picks the object key for content; a retired name (see the Publisher's clean-up) gets a fresh one. */
export type ObjectNamer = (hash: string) => string;

/**
 * Runs `work` on every item, PUBLISH.uploadsAtOnce at a time. After a failure nothing new starts, and the error is
 * thrown once the work under way has ended, so nothing is written after this returns.
 */
async function eachAtOnce<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async () => {
    try {
      while (next < items.length) await work(items[next++]!);
    } catch (error) {
      next = items.length;
      throw error;
    }
  };
  const failed = (await Promise.allSettled(Array.from({ length: PUBLISH.uploadsAtOnce }, lane))).find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

const toBytes = (body: string | Uint8Array) => (typeof body === "string" ? new TextEncoder().encode(body) : body);

async function storeBytes(env: Env, bytes: Uint8Array, contentType: string, known: Set<string>, namer: ObjectNamer, newKeys: string[]): Promise<string> {
  const key = `${OBJECT_PREFIX}${namer(await sha256Hex(bytes))}`;
  if (!known.has(key)) {
    // Noted before the write, so another path with the same content does not store it a second time.
    known.add(key);
    newKeys.push(key);
    await env.MEDIA.put(key, bytes, { httpMetadata: { contentType } });
  }
  return key;
}

async function storeObject(env: Env, file: RenderedFile, known: Set<string>, namer: ObjectNamer, newKeys: string[]): Promise<ListedObject> {
  const key = await storeBytes(env, toBytes(file.body), file.contentType, known, namer, newKeys);
  return { key, type: file.contentType, ...(file.immutable ? { immutable: true } : {}), ...(file.forms ? { forms: true } : {}), ...(file.analytics ? { analytics: true } : {}), ...(file.googleAnalytics ? { googleAnalytics: true } : {}) };
}

/** The key a rendered file is stored under, unless that name was retired. */
export const objectKeyOf = async (file: RenderedFile): Promise<string> => `${OBJECT_PREFIX}${await sha256Hex(toBytes(file.body))}`;

/** Every object key a list uses, its route files included. Clean-up marks these; a build skips uploading them. */
export const listedKeys = (list: VersionList): string[] => [...Object.values(list.paths).map((object) => object.key), list.notFound.key, ...(list.routeFiles ?? [])];

/**
 * Renders the site version and uploads what it needs. `previous` is the live list: objects it already
 * uses are in storage, so they are not uploaded again.
 * `checkRunner` is called after every write so a runner whose lease has passed stops at once.
 */
export async function buildVersion(env: Env, versionId: string, input: BuildInput, previous: VersionList | null, namer: ObjectNamer, loadAsset: AssetLoader, checkRunner: () => void): Promise<BuiltVersion> {
  await env.MEDIA.put(buildInputKey(versionId), JSON.stringify(input), { httpMetadata: { contentType: "application/json" } });
  checkRunner();
  const rendered = await renderSite(input, loadAsset);
  const known = new Set<string>(previous ? listedKeys(previous) : []);
  const newKeys: string[] = [];
  const paths: VersionList["paths"] = {};
  await eachAtOnce([...rendered.files], async ([path, file]) => {
    paths[path] = await storeObject(env, file, known, namer, newKeys);
    checkRunner();
  });
  const notFound = await storeObject(env, rendered.notFound, known, namer, newKeys);
  const redirects: VersionList["redirects"] = Object.fromEntries(rendered.redirects);
  // Route files go up before the index that names them, so a reader never finds a name with no object.
  const routes: VersionIndex["routes"] = [];
  for (const { first, file } of splitRoutes(paths, redirects, PUBLISH.routeFilePaths)) {
    routes.push({ first, key: await storeBytes(env, toBytes(JSON.stringify(file)), "application/json", known, namer, newKeys) });
    checkRunner();
  }
  const index: VersionIndex = { id: versionId, routes, notFound };
  await env.MEDIA.put(versionListKey(versionId), JSON.stringify(index), { httpMetadata: { contentType: "application/json" } });
  checkRunner();
  const list: VersionList = { id: versionId, paths, redirects, notFound, routeFiles: routes.map((route) => route.key) };
  return { list, newKeys };
}

/** What `site/versions/<id>.json` holds: an index of route files, or a whole list written before them. */
export async function readStoredList(env: Env, versionId: string): Promise<StoredVersionList | null> {
  const object = await env.MEDIA.get(versionListKey(versionId));
  return object ? ((await object.json()) as StoredVersionList) : null;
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
  const list: VersionList = { id: stored.id, paths: {}, redirects: {}, notFound: stored.notFound, routeFiles: stored.routes.map((route) => route.key) };
  // Batches of ROUTE_READS_AT_ONCE keep a large site's reads quick without holding many R2 bodies open at once.
  for (let start = 0; start < stored.routes.length; start += ROUTE_READS_AT_ONCE) {
    const files = await Promise.all(stored.routes.slice(start, start + ROUTE_READS_AT_ONCE).map((route) => readRouteFile(env, route.key)));
    // Merged in index order, so the result is the same as reading the files one by one.
    for (const file of files) {
      Object.assign(list.paths, file.paths);
      Object.assign(list.redirects, file.redirects);
    }
  }
  return list;
}

export async function readStoredInput(env: Env, versionId: string): Promise<BuildInput | null> {
  const object = await env.MEDIA.get(buildInputKey(versionId));
  return object ? ((await object.json()) as BuildInput) : null;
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
