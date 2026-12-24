// What visitors get, kept apart from the admin's own copies in published_state and changed only by the
// Publisher applying site_ops in number order. Each operation is one D1 batch whose first statement
// moves the applied_seq watermark from the previous number to this one; every later statement runs
// only where the watermark holds this number, so an operation applied out of turn changes nothing.
//
// Keys: applied_seq, settings, menus, entry:<id> (its publication id), schedule:<id> (the schedule
// revision a due-publish must match), redirect:<old path> (the entry that used it), custom_redirect:<old
// path> (a redirect added by hand or by an import, with where it points), fonts (the uploaded fonts of
// the site version Make live brought back, until the next appearance save).

import { fontsInUse } from "../fonts/fonts";
import { nowIso } from "../lib/time";
import type { BuildInput, PublicSettings } from "../render/input";
import { withPolicyDate } from "../render/privacy";
import type { SiteOp } from "./ops";

export const WATERMARK_KEY = "applied_seq";
/** The key prefix of redirects added by hand or by an import. It does not start with "redirect:", so the entries' redirects never match it. */
export const CUSTOM_REDIRECT_PREFIX = "custom_redirect:";
/**
 * The uploaded fonts a restored site version was built with. Its settings name those families, and
 * one may have been removed or uploaded again since, so builds draw them from this copy rather than
 * from the fonts table (src/publisher/build.ts).
 */
export const RESTORED_FONTS_KEY = "fonts";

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

async function publishStatements(db: D1Database, reader: StateReader, entryId: string, publicationId: string, seq: number): Promise<D1PreparedStatement[]> {
  const previous = (await reader.get(`entry:${entryId}`)) as string | undefined;
  const oldPath = previous ? await reader.publicationPath(previous) : null;
  const newPath = await reader.publicationPath(publicationId);
  const statements = [setStatement(db, `entry:${entryId}`, publicationId, seq), deleteStatement(db, `schedule:${entryId}`, seq)];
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

/** Make live sets every entry, the settings, menus and redirects to what that site version showed. */
async function makeLiveStatements(db: D1Database, reader: StateReader, siteVersionId: string, seq: number): Promise<D1PreparedStatement[]> {
  const input = await reader.buildInput(siteVersionId);
  if (!input) throw new Error(`The build input of site version ${siteVersionId} is missing.`);
  const current = (await reader.get("settings")) as PublishedSettings | undefined;
  return [
    deletePrefixStatement(db, "entry:", seq),
    deletePrefixStatement(db, "redirect:", seq),
    ...input.entries.map((entry) => setStatement(db, `entry:${entry.entryId}`, entry.publicationId, seq)),
    ...input.redirects.map((redirect) => setStatement(db, `redirect:${redirect.from}`, redirect.entryId, seq)),
    // Redirects added by hand or by an import are left as they are: they live in the redirects
    // table and own their addresses there, and Settings › Reading lists that table, so restoring an
    // older list would serve redirects the screen no longer shows, or drop ones it still shows.
    setStatement(db, "settings", { settings: restoredSettings(input.settings, current?.settings), adminPath: input.adminPath }, seq),
    setStatement(db, "menus", input.menus, seq),
    // Only the fonts the restored settings draw: those are the files kept for this version. A version
    // built before fonts could be uploaded used none.
    setStatement(db, RESTORED_FONTS_KEY, fontsInUse(input.fonts ?? [], input.settings.appearance), seq),
  ];
}

/**
 * True when a settings operation replaces the public appearance. The admin's appearance can only name
 * fonts in the fonts table, so the restored version's own font list no longer applies.
 */
const appearanceReplaced = (op: SettingsOp): boolean => !op.groups || op.groups.includes("appearance");

type PublishedSettings = { settings: PublicSettings; adminPath: string };
type SettingsOp = Extract<SiteOp, { kind: "settings" }>;
type MenusOp = Extract<SiteOp, { kind: "menus" }>;

/**
 * The public settings after a settings operation: only the groups it changed replace the public
 * copy, so an operation carrying another save's older copy of a group leaves that group alone.
 * Operations run one at a time in number order, so reading the public copy here cannot race.
 */
async function mergedSettings(reader: StateReader, op: SettingsOp): Promise<PublishedSettings> {
  const current = (await reader.get("settings")) as PublishedSettings | undefined;
  if (!current || !op.groups) return { settings: withPolicyDate(op.settings, current?.settings, nowIso()), adminPath: op.adminPath };
  const settings = { ...current.settings };
  for (const group of op.groups) if (group in op.settings) (settings as Record<string, unknown>)[group] = op.settings[group as keyof PublicSettings];
  return { settings: withPolicyDate(settings, current.settings, nowIso()), adminPath: op.groups.includes("security") ? op.adminPath : current.adminPath };
}

/** The public menus after a menus operation: only the locations it changed replace the public copy. */
async function mergedMenus(reader: StateReader, op: MenusOp): Promise<MenusOp["menus"]> {
  const current = (await reader.get("menus")) as MenusOp["menus"] | undefined;
  if (!current || !op.locations) return op.menus;
  const menus = { ...current };
  for (const location of op.locations) menus[location] = op.menus[location];
  return menus;
}

async function opStatements(db: D1Database, reader: StateReader, op: SiteOp, seq: number): Promise<D1PreparedStatement[]> {
  switch (op.kind) {
    case "publish":
      return publishStatements(db, reader, op.entryId, op.publicationId, seq);
    case "due_publish": {
      // A cancel or a newer schedule numbered before this raised or cleared the revision: do nothing.
      const scheduled = (await reader.get(`schedule:${op.entryId}`)) as { revision: number } | undefined;
      return scheduled?.revision === op.revision ? publishStatements(db, reader, op.entryId, op.publicationId, seq) : [];
    }
    case "unpublish":
      return [deleteStatement(db, `entry:${op.entryId}`, seq)];
    case "schedule":
      return [setStatement(db, `schedule:${op.entryId}`, { revision: op.revision, publicationId: op.publicationId }, seq)];
    case "cancel_schedule":
      return [deleteStatement(db, `schedule:${op.entryId}`, seq)];
    case "settings":
      return [setStatement(db, "settings", await mergedSettings(reader, op), seq), ...(appearanceReplaced(op) ? [deleteStatement(db, RESTORED_FONTS_KEY, seq)] : [])];
    case "menus":
      return [setStatement(db, "menus", await mergedMenus(reader, op), seq)];
    case "make_live":
      return makeLiveStatements(db, reader, op.siteVersionId, seq);
    case "redirect":
      return [op.to === null ? deleteStatement(db, `${CUSTOM_REDIRECT_PREFIX}${op.from}`, seq) : setStatement(db, `${CUSTOM_REDIRECT_PREFIX}${op.from}`, op.to, seq)];
    case "drop_redirect":
      return [deleteStatement(db, `redirect:${op.from}`, seq)];
    case "comments":
    case "profile":
    case "rebuild":
      return [];
  }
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
