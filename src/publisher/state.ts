// What visitors get, kept apart from the admin's own copies in published_state and changed only by the
// Publisher: it applies site_ops in number order, and drops the records of entries in the trash or deleted for good (settleEntries). Each operation is one D1 batch whose first statement
// moves the applied_seq watermark from the previous number to this one; every later statement runs
// only where the watermark holds this number, so an operation applied out of turn changes nothing.
//
// Keys: applied_seq, settings, menus, entry:<id> (its publication id), schedule:<id> (the schedule
// revision a due-publish must match), redirect:<old path> (the entry that used it), custom_redirect:<old
// path> (a redirect added by hand or by an import, with where it points), fonts (the uploaded fonts of
// the site version Make live brought back, until other fonts are chosen).

import { historyBinds, historyRows } from "./bulk";
import { fontFamiliesOf, fontsInUse } from "../fonts/fonts";
import { nowIso } from "../lib/time";
import type { BuildInput, PublicSettings } from "../render/input";
import { withPolicyDate } from "../render/privacy";
import type { SiteOp } from "./ops";

export const WATERMARK_KEY = "applied_seq";
/** The number of the last operation applied. */
const APPLIED_SEQ = `(SELECT CAST(value_json AS INTEGER) FROM published_state WHERE key = '${WATERMARK_KEY}')`;
/**
 * The site versions that a Make live goes back to and the live site does not show yet. An operation can be applied in one
 * run and built in a later one, and that build still needs the version's theme and fonts.
 */
export const AWAITED_VERSIONS_SQL = "SELECT json_extract(payload_json, '$.siteVersionId') AS id FROM site_ops WHERE kind = 'make_live' AND seq > (SELECT COALESCE(MAX(applied_seq), 0) FROM site_versions WHERE status = 'live')";
/** The key prefix of redirects added by hand or by an import. It does not start with "redirect:", so the entries' redirects never match it. */
export const CUSTOM_REDIRECT_PREFIX = "custom_redirect:";
/**
 * The uploaded fonts a restored site version was built with. Its settings name those families, and
 * one may have been removed or uploaded again since, so builds draw them from this copy rather than
 * from the fonts table (src/publisher/build.ts).
 */
export const RESTORED_FONTS_KEY = "fonts";

/**
 * The published record of the projects' order, entry id to position. It goes over the position each publication
 * was frozen with, so a reorder reaches the site without publishing anyone's unfinished changes.
 */
export const ORDER_KEY = "order";
/** The order a site version shows its projects in, as the record holds it. */
export const projectPositions = (entries: BuildInput["entries"]): Record<string, number> => Object.fromEntries(entries.filter((entry) => entry.type === "project").map((entry) => [entry.entryId, entry.menu_order]));

/** The published records Make live clears before it writes its own. */
export const MAKE_LIVE_CLEARS = ["entry:", "redirect:"] as const;

export interface StateReader {
  get(key: string): Promise<unknown>;
  publicationPath(publicationId: string): Promise<string | null>;
  buildInput(siteVersionId: string): Promise<BuildInput | null>;
}

const watermarkHolds = "(SELECT value_json FROM published_state WHERE key = 'applied_seq') = ?";

function setStatement(db: D1Database, key: string, value: unknown, seq: number): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO published_state (key, value_json, op_seq) SELECT ?, ?, ? WHERE ${watermarkHolds} ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, op_seq = excluded.op_seq`)
    .bind(key, JSON.stringify(value), seq, String(seq));
}

const deleteStatement = (db: D1Database, key: string, seq: number) => db.prepare(`DELETE FROM published_state WHERE key = ? AND ${watermarkHolds}`).bind(key, String(seq));
const deletePrefixStatement = (db: D1Database, prefix: string, seq: number) => db.prepare(`DELETE FROM published_state WHERE key LIKE ? AND ${watermarkHolds}`).bind(`${prefix}%`, String(seq));

async function publishStatements(db: D1Database, reader: StateReader, entryId: string, publicationId: string, seq: number, keepsSchedule = false): Promise<D1PreparedStatement[]> {
  const previous = (await reader.get(`entry:${entryId}`)) as string | undefined;
  const oldPath = previous ? await reader.publicationPath(previous) : null;
  const newPath = await reader.publicationPath(publicationId);
  const statements = [setStatement(db, `entry:${entryId}`, publicationId, seq), ...(keepsSchedule ? [] : [deleteStatement(db, `schedule:${entryId}`, seq)])];
  // A changed address keeps the old one as a redirect owned by the entry; moving back drops it.
  if (oldPath && newPath && oldPath !== newPath) statements.push(setStatement(db, `redirect:${oldPath}`, entryId, seq));
  if (newPath) statements.push(deleteStatement(db, `redirect:${newPath}`, seq));
  return statements;
}

/**
 * An older site version's settings, with what Make live does not bring back: the current choices
 * about visitors' data. The spam checks and translation run on the admin's switches and AI model, which
 * Make live leaves alone, so the policy keeps naming the services that receive data now. Analytics and the
 * privacy settings stay as they are too, so undoing a design change never starts an analytics
 * service the owner removed or drops a cookie notice they have turned on since.
 */
function restoredSettings(restored: PublicSettings, current: PublicSettings | undefined): PublicSettings {
  if (!current) return withPolicyDate(restored, undefined, nowIso());
  const privacy = current.privacy ?? restored.privacy;
  const { googleAnalyticsId, webAnalyticsToken, checks, aiProvider } = current.integrations ?? {};
  const settings: PublicSettings = {
    ...restored,
    ...(restored.integrations ? { integrations: { ...restored.integrations, checks, aiProvider, googleAnalyticsId, webAnalyticsToken } } : {}),
    ...(restored.email ? { email: { ...restored.email, translateMessages: current.email?.translateMessages } } : {}),
    ...(privacy ? { privacy } : {}),
  };
  return withPolicyDate(settings, current, nowIso());
}

/**
 * What Make live puts in the published state in place of its entries, redirects, settings, menus and fonts. Its
 * preview (readBuildInput) builds from the same.
 */
export function makeLiveState(input: BuildInput, current: PublishedSettings | undefined): Map<string, unknown> {
  return new Map<string, unknown>([
    ...input.entries.map((entry): [string, unknown] => [`entry:${entry.entryId}`, entry.publicationId]),
    ...input.redirects.map((redirect): [string, unknown] => [`redirect:${redirect.from}`, redirect.entryId]),
    // Redirects added by hand or by an import are left as they are: they live in the redirects
    // table and own their addresses there, and Settings › Reading lists that table, so restoring an
    // older list would serve redirects the screen no longer shows, or drop ones it still shows.
    // The admin address is security configuration: it stays where it is now, as the Security screen shows it.
    ["settings", { settings: restoredSettings(input.settings, current?.settings), adminPath: current?.adminPath ?? input.adminPath }],
    ["menus", input.menus],
    [ORDER_KEY, projectPositions(input.entries)],
    // Only the fonts the restored settings draw: those are the files kept for this version. A version
    // built before fonts could be uploaded used none.
    [RESTORED_FONTS_KEY, fontsInUse(input.fonts ?? [], input.settings.appearance)],
  ]);
}

/**
 * Operations not applied yet whose result Make live leaves as it is: a redirect added or removed by hand, and the
 * privacy, analytics and check settings (restoredSettings). It replaces what the others do.
 */
export const KEPT_BY_MAKE_LIVE_SQL = `SELECT payload_json FROM site_ops WHERE kind IN ('settings', 'redirect') AND seq > ${APPLIED_SEQ} ORDER BY seq`;

/** Puts those operations into `state`, the published records by key, as the Publisher does before a Make live asked for now. */
export function applyKeptByMakeLive(state: Map<string, unknown>, ops: readonly SiteOp[]): void {
  for (const op of ops) {
    if (op.kind === "settings") state.set("settings", mergedSettings(state.get("settings") as PublishedSettings | undefined, op));
    else if (op.kind === "redirect" && op.to === null) state.delete(`${CUSTOM_REDIRECT_PREFIX}${op.from}`);
    else if (op.kind === "redirect") state.set(`${CUSTOM_REDIRECT_PREFIX}${op.from}`, op.to);
  }
}

/** Make live sets every entry, the settings, menus and redirects to what that site version showed. */
async function makeLiveStatements(db: D1Database, reader: StateReader, siteVersionId: string, seq: number): Promise<D1PreparedStatement[]> {
  const input = await reader.buildInput(siteVersionId);
  if (!input) throw new Error(`The build input of site version ${siteVersionId} is missing.`);
  const current = (await reader.get("settings")) as PublishedSettings | undefined;
  return [
    ...MAKE_LIVE_CLEARS.map((prefix) => deletePrefixStatement(db, prefix, seq)),
    ...(input.history
      ? [
          db
            .prepare(
              `INSERT INTO published_state(key,value_json,op_seq)
      SELECT 'entry:' || entry_id,json_quote(publication_id),? FROM (${historyRows}) WHERE ${watermarkHolds}`,
            )
            .bind(seq, ...historyBinds(input.history), String(seq)),
        ]
      : []),
    ...[...makeLiveState(input, current)].map(([key, value]) => setStatement(db, key, value, seq)),
  ];
}

/**
 * True when a settings operation picks other fonts, which the fonts table has. Until then the site keeps drawing
 * the restored version's own files: a change to the footer text is no reason to swap them for a font uploaded
 * under the same name since.
 */
const picksOtherFonts = (before: PublicSettings["appearance"] | undefined, after: PublicSettings["appearance"]): boolean => !before || fontFamiliesOf(before).sort().join("\n") !== fontFamiliesOf(after).sort().join("\n");

export type PublishedSettings = { settings: PublicSettings; adminPath: string };
type SettingsOp = Extract<SiteOp, { kind: "settings" }>;
type Menus = Extract<SiteOp, { kind: "menus" }>["menus"];

/**
 * The public settings after a settings operation: only the groups it changed replace the public
 * copy, so an operation carrying another save's older copy of a group leaves that group alone.
 * Operations run one at a time in number order, so the public copy read before each cannot race.
 */
function mergedSettings(current: PublishedSettings | undefined, op: SettingsOp): PublishedSettings {
  if (!current || !op.groups) return { settings: withPolicyDate(op.settings, current?.settings, nowIso()), adminPath: op.adminPath };
  const settings = { ...current.settings };
  for (const group of op.groups) if (group in op.settings) (settings as Record<string, unknown>)[group] = op.settings[group as keyof PublicSettings];
  return { settings: withPolicyDate(settings, current.settings, nowIso()), adminPath: op.groups.includes("security") ? op.adminPath : current.adminPath };
}

/** The public menus after an operation that changed `changed`: the other location keeps the public copy. */
const mergedMenus = async (reader: StateReader, changed: Partial<Menus>): Promise<Menus> => ({ header: [], footer: [], ...((await reader.get("menus")) as Menus | undefined), ...changed });

/** What a menus operation changed. One recorded without `locations` replaces both, and so does the first of all. */
async function changedByMenusOp(reader: StateReader, op: Extract<SiteOp, { kind: "menus" }>): Promise<Partial<Menus>> {
  if (!op.locations || !(await reader.get("menus"))) return op.menus;
  return Object.fromEntries(op.locations.map((location) => [location, op.menus[location]]));
}

async function opStatements(db: D1Database, reader: StateReader, op: SiteOp, seq: number): Promise<D1PreparedStatement[]> {
  switch (op.kind) {
    case "publish":
      return publishStatements(db, reader, op.entryId, op.publicationId, seq, op.keepsSchedule);
    case "due_publish": {
      // A cancel or a newer schedule numbered before this raised or cleared the revision: do nothing.
      const scheduled = (await reader.get(`schedule:${op.entryId}`)) as { revision: number } | undefined;
      return scheduled?.revision === op.revision ? publishStatements(db, reader, op.entryId, op.publicationId, seq) : [];
    }
    case "unpublish":
      // The pending schedule ended with it, and the record would keep that copy, its pictures and its address in use.
      // Not one the entry still holds, or that has come due since: an unpublish recorded by an earlier version of Kaku
      // left the schedule standing.
      return [
        deleteStatement(db, `entry:${op.entryId}`, seq),
        db
          .prepare(`DELETE FROM published_state WHERE key = ? AND ${watermarkHolds} AND NOT EXISTS (SELECT 1 FROM entries WHERE id = ? AND json_extract(published_state.value_json, '$.publicationId') IN (scheduled_publication_id, published_publication_id))`)
          .bind(`schedule:${op.entryId}`, String(seq), op.entryId),
      ];
    case "schedule":
      return [setStatement(db, `schedule:${op.entryId}`, { revision: op.revision, publicationId: op.publicationId }, seq)];
    case "cancel_schedule":
      return [deleteStatement(db, `schedule:${op.entryId}`, seq)];
    case "settings": {
      const current = (await reader.get("settings")) as PublishedSettings | undefined;
      const next = mergedSettings(current, op);
      return [setStatement(db, "settings", next, seq), ...(picksOtherFonts(current?.settings.appearance, next.settings.appearance) ? [deleteStatement(db, RESTORED_FONTS_KEY, seq)] : []), ...(op.menus ? [setStatement(db, "menus", await mergedMenus(reader, op.menus), seq)] : [])];
    }
    case "menus":
      return [setStatement(db, "menus", await mergedMenus(reader, await changedByMenusOp(reader, op)), seq)];
    case "order":
      return [setStatement(db, ORDER_KEY, op.positions, seq)];
    case "make_live":
      return makeLiveStatements(db, reader, op.siteVersionId, seq);
    case "redirect":
      return [op.to === null ? deleteStatement(db, `${CUSTOM_REDIRECT_PREFIX}${op.from}`, seq) : setStatement(db, `${CUSTOM_REDIRECT_PREFIX}${op.from}`, op.to, seq)];
    case "drop_redirect":
      return [deleteStatement(db, `redirect:${op.from}`, seq)];
    case "comments":
    case "profile":
    case "media":
    case "rebuild":
      return [];
  }
}

/** An operation not applied yet that decides what the entry shows. */
const DECIDED_LATER = `EXISTS (
  SELECT 1 FROM site_ops o WHERE o.seq > ${APPLIED_SEQ}
    AND (o.kind = 'make_live' OR (o.kind IN ('publish', 'due_publish', 'unpublish') AND json_extract(o.payload_json, '$.entryId') = entries.id)))`;

/**
 * Brings the entries and the published state in line, once operations are applied and before a build. The request
 * that records an operation sets its entries itself, except a Make live recorded by Kaku 1.0: its entries kept a
 * status that says something else than what visitors get. An entry in the trash, or deleted for good, has no page, whatever a Make live
 * brought back. Entries that a waiting operation decides are left to it.
 */
export async function settleEntries(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM published_state WHERE key LIKE 'entry:%' AND substr(key, 7) NOT IN (SELECT id FROM entries WHERE deleted_at IS NULL)"),
    // Nor has it old addresses: such a record would keep each of them taken for good, and no screen lists it.
    db.prepare("DELETE FROM published_state WHERE key LIKE 'redirect:%' AND json_extract(value_json, '$') NOT IN (SELECT id FROM entries WHERE deleted_at IS NULL)"),
    db.prepare(
      `UPDATE entries SET status = 'published', published_publication_id = json_extract(s.value_json, '$'),
         published_at = COALESCE((SELECT json_extract(p.data_json, '$.published_at') FROM entry_publications p WHERE p.id = json_extract(s.value_json, '$')), entries.published_at)
       FROM published_state s
       WHERE s.key = 'entry:' || entries.id AND entries.deleted_at IS NULL AND entries.published_publication_id IS NOT json_extract(s.value_json, '$') AND NOT ${DECIDED_LATER}`,
    ),
    db.prepare(
      `UPDATE entries SET status = CASE WHEN scheduled_publication_id IS NULL THEN 'draft' ELSE 'scheduled' END, published_publication_id = NULL
       WHERE published_publication_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM published_state s WHERE s.key = 'entry:' || entries.id) AND NOT ${DECIDED_LATER}`,
    ),
  ]);
}

/**
 * Applies one operation on top of `previousSeq`. Numbers can skip (a refused insert never takes one),
 * so the watermark moves from the last applied number rather than from seq - 1. Returns false when
 * the watermark was elsewhere, which means another runner got there first.
 */
export async function applyOp(db: D1Database, reader: StateReader, op: SiteOp, seq: number, previousSeq: number): Promise<boolean> {
  const statements = await opStatements(db, reader, op, seq);
  const [moved] = await db.batch([
    db.prepare("UPDATE published_state SET value_json = ?, op_seq = ? WHERE key = 'applied_seq' AND value_json = ?").bind(String(seq), seq, String(previousSeq)),
    ...statements,
  ]);
  return (moved?.meta.changes ?? 0) === 1;
}
