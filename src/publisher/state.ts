// What visitors get, kept apart from the admin's own copies in published_state and changed only by the
// Publisher applying site_ops in number order. Each operation is one D1 batch whose first statement
// moves the applied_seq watermark from the previous number to this one; every later statement runs
// only where the watermark holds this number, so an operation applied out of turn changes nothing.
//
// Keys: applied_seq, settings, menus, entry:<id> (its publication id), schedule:<id> (the schedule
// revision a due-publish must match), redirect:<old path> (the entry that used it).

import type { BuildInput } from "../render/input";
import type { SiteOp } from "./ops";

export const WATERMARK_KEY = "applied_seq";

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

/** Make live sets every entry, the settings, menus and redirects to what that site version showed. */
async function makeLiveStatements(db: D1Database, reader: StateReader, siteVersionId: string, seq: number): Promise<D1PreparedStatement[]> {
  const input = await reader.buildInput(siteVersionId);
  if (!input) throw new Error(`The build input of site version ${siteVersionId} is missing.`);
  return [
    deletePrefixStatement(db, "entry:", seq),
    deletePrefixStatement(db, "redirect:", seq),
    ...input.entries.map((entry) => setStatement(db, `entry:${entry.entryId}`, entry.publicationId, seq)),
    ...input.redirects.map((redirect) => setStatement(db, `redirect:${redirect.from}`, redirect.entryId, seq)),
    setStatement(db, "settings", { settings: input.settings, adminPath: input.adminPath }, seq),
    setStatement(db, "menus", input.menus, seq),
  ];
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
      return [setStatement(db, "settings", { settings: op.settings, adminPath: op.adminPath }, seq)];
    case "menus":
      return [setStatement(db, "menus", op.menus, seq)];
    case "make_live":
      return makeLiveStatements(db, reader, op.siteVersionId, seq);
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
