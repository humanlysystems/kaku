// Messages from the contact form (comments are in comments.ts).

import { containsSql } from "../db/search";
import type { ApiContext } from "./context";
import { auditFor, requireCapability } from "./context";
import { conflict, json, notFound, readJson } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, oneOf, text } from "../http/validate";
import { reportToAkismet } from "../checks/run";
import { NO_SENDER } from "../forms/checks";
import { CONTACT_PAGE_PATH } from "../render/comments";

/** True while the message is as it was read: the guard for audit rows written beside a change to it. */
const stillAsRead = (id: string | undefined, status: string, note: string | null) => ({ sql: "EXISTS (SELECT 1 FROM messages WHERE id = ? AND status = ? AND note IS ?)", bindings: [id, status, note] });

const MESSAGE_STATUSES = ["new", "read", "spam", "archived"] as const;
const PAGE_SIZE = 30;
const SEARCH_MAX = 100;

async function listMessages(context: ApiContext): Promise<Response> {
  requireCapability(context, "messages");
  const params = context.url.searchParams;
  const status = (MESSAGE_STATUSES as readonly string[]).includes(params.get("status") ?? "") ? params.get("status") : null;
  const page = Math.max(1, Math.min(10_000, Number.parseInt(params.get("page") ?? "1", 10) || 1));
  // The inbox shows new and read together; spam and archived are separate tabs.
  const conditions = [status === null ? "status IN ('new', 'read')" : "status = ?"];
  const bindings: unknown[] = status === null ? [] : [status];
  // Search looks in the sender's name and address and in the message, original or translated.
  const search = (params.get("q") ?? "").trim().slice(0, SEARCH_MAX);
  if (search) {
    conditions.push(`(${["name", "email", "body", "body_translated"].map((column) => containsSql(column)).join(" OR ")})`);
    bindings.push(search, search, search, search);
  }
  const where = conditions.join(" AND ");
  const [rows, counts] = await context.env.DB.batch<Record<string, unknown>>([
    context.env.DB.prepare(`SELECT id, name, email, body, body_translated, language, translated_by, spam_score, status, note, created_at FROM messages WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(...bindings, PAGE_SIZE, (page - 1) * PAGE_SIZE),
    context.env.DB.prepare("SELECT status, COUNT(*) AS n FROM messages GROUP BY status"),
  ]);
  return json({ messages: rows?.results ?? [], page, pageSize: PAGE_SIZE, counts: Object.fromEntries((counts?.results ?? []).map((row) => [row.status, row.n])) });
}

/** Tries for one save. Opening a message marks it read beside whatever the person does next, so a save may find it just changed. */
const UPDATE_ATTEMPTS = 3;

async function updateMessage(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "messages");
  const body = asBody(await readJson(context.request, 4_000));
  const status = oneOf(body, "status", MESSAGE_STATUSES);
  const note = body.note === undefined ? null : text(body, "note", { max: 2000, optional: true });
  const { DB } = context.env;
  for (let attempt = 1; attempt <= UPDATE_ATTEMPTS; attempt++) {
    const current = await DB.prepare("SELECT status, note FROM messages WHERE id = ?").bind(params.id).first<{ status: string; note: string | null }>();
    if (!current) throw notFound();
    const noteChanged = note !== null && note !== (current.note ?? "");
    // The admin marks a new message read when someone opens it; that is reading, not a change to record. It moves
    // only a new message: the list it was opened from can be older than someone's Archive or Spam.
    const onlyOpened = status === "read" && !noteChanged;
    if (!noteChanged && (status === current.status || (onlyOpened && current.status !== "new"))) return json({ ok: true });
    const guard = stillAsRead(params.id, current.status, current.note);
    const results = await DB.batch([
      ...(onlyOpened ? [] : [auditFor(context, { action: "message_updated", target: `${params.id}:${status}`, outcome: "done" }, guard)]),
      // Moving a message starts its 30 days in Spam again; saving a note on it does not.
      DB.prepare(`UPDATE messages SET discarded_at = CASE WHEN status = ? THEN discarded_at END, status = ?, note = COALESCE(?, note) WHERE id = ? AND ${guard.sql}`).bind(status, status, note, params.id, ...guard.bindings),
    ]);
    // A message moved while it was being opened stays where it was put.
    if (results.at(-1)?.meta.changes === 1 || onlyOpened) return json({ ok: true });
  }
  throw conflict("This message changed in the meantime. Reload and try again.");
}

async function deleteMessage(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "messages");
  const [, deleted] = await context.env.DB.batch([
    auditFor(context, { action: "message_deleted", target: params.id ?? "", outcome: "done" }, { sql: "EXISTS (SELECT 1 FROM messages WHERE id = ?)", bindings: [params.id] }),
    context.env.DB.prepare("DELETE FROM messages WHERE id = ?").bind(params.id),
  ]);
  if (!deleted?.meta.changes) throw notFound();
  return json({ ok: true });
}

interface MessageForReport {
  id: string;
  name: string;
  email: string;
  body: string;
  status: string;
  note: string | null;
}

/**
 * Mark as spam and Not spam for a contact message. Not spam puts it back in the inbox as read. Both
 * are reported to Akismet when it checks messages; the IP is never stored, so it is not sent.
 */
async function reclassifyMessage(context: ApiContext, id: string | undefined, verdict: "spam" | "ham"): Promise<Response> {
  requireCapability(context, "messages");
  const message = await context.env.DB.prepare("SELECT id, name, email, body, status, note FROM messages WHERE id = ?").bind(id ?? "").first<MessageForReport>();
  if (!message) throw notFound();
  if (verdict === "ham" && message.status !== "spam") throw conflict("This message is not in Spam.");
  const next = verdict === "spam" ? "spam" : "read";
  if (message.status === next) return json({ ok: true });
  const guard = stillAsRead(message.id, message.status, message.note);
  const [, updated] = await context.env.DB.batch([
    auditFor(context, { action: verdict === "spam" ? "message_marked_spam" : "message_marked_not_spam", target: message.id, outcome: "done" }, guard),
    context.env.DB.prepare(`UPDATE messages SET status = ?, discarded_at = NULL WHERE id = ? AND ${guard.sql}`).bind(next, message.id, ...guard.bindings),
  ]);
  if (updated?.meta.changes !== 1) throw conflict("This message changed in the meantime. Reload and try again.");
  context.ctx.waitUntil(reportToAkismet(context.env, { kind: "message", id: message.id, name: message.name, email: message.email, body: message.body, ...NO_SENDER, permalink: `${context.env.SITE_ORIGIN}${CONTACT_PAGE_PATH}` }, verdict));
  return json({ ok: true });
}

export function inboxRoutes(router: Router<ApiContext>): void {
  router.get("/messages", listMessages);
  router.put("/messages/:id", updateMessage);
  router.delete("/messages/:id", deleteMessage);
  router.post("/messages/:id/spam", (context, params) => reclassifyMessage(context, params.id, "spam"));
  router.post("/messages/:id/not-spam", (context, params) => reclassifyMessage(context, params.id, "ham"));
}
