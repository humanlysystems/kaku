// Messages from the contact form (comments are in comments.ts), and the dashboard summary with its quick draft.

import type { ApiContext } from "./context";
import { auditFor, requestMeta, requireCapability } from "./context";
import { createDraft, getEntry, saveWorkingCopy } from "../content/entries";
import { readSettings } from "../db/settings";
import { conflict, json, notFound, readJson } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, oneOf, text } from "../http/validate";
import { can } from "../auth/permissions";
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
    conditions.push("(name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR COALESCE(body_translated, '') LIKE ? ESCAPE '\\')");
    const pattern = `%${search.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
    bindings.push(pattern, pattern, pattern, pattern);
  }
  const where = conditions.join(" AND ");
  const [rows, counts] = await context.env.DB.batch<Record<string, unknown>>([
    context.env.DB.prepare(`SELECT id, name, email, body, body_translated, language, spam_score, status, note, created_at FROM messages WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(...bindings, PAGE_SIZE, (page - 1) * PAGE_SIZE),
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
    if (status === current.status && !noteChanged) return json({ ok: true });
    // The admin marks a new message read when someone opens it; that is reading, not a change to record.
    const onlyOpened = current.status === "new" && status === "read" && !noteChanged;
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

async function dashboard(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  const mine = can(session.user.role, "edit_others") ? "" : " AND created_by = ?";
  const mineBinding = can(session.user.role, "edit_others") ? [] : [session.user.id];
  const db = context.env.DB;
  const [counts, recent, messages, failed, live] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT type, status, COUNT(*) AS n FROM entries WHERE deleted_at IS NULL${mine} GROUP BY type, status`).bind(...mineBinding),
    db.prepare(`SELECT id, title, status, updated_at, published_at, scheduled_for FROM entries WHERE type = 'post' AND deleted_at IS NULL${mine} ORDER BY updated_at DESC LIMIT 5`).bind(...mineBinding),
    can(session.user.role, "messages")
      ? db.prepare("SELECT id, name, body, created_at, status FROM messages WHERE status = 'new' ORDER BY created_at DESC LIMIT 3")
      : db.prepare("SELECT NULL AS id WHERE 0"),
    db.prepare("SELECT id, kind, error, updated_at FROM publish_jobs WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 1"),
    db.prepare("SELECT id, generation, live_at FROM site_versions WHERE status = 'live' ORDER BY generation DESC LIMIT 1"),
  ]);
  const media = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes, SUM(CASE WHEN alt = '' AND mime LIKE 'image/%' THEN 1 ELSE 0 END) AS missing_alt FROM media WHERE trashed_at IS NULL").first<{ n: number; bytes: number; missing_alt: number }>();
  const spamMessages = can(session.user.role, "messages") ? ((await db.prepare("SELECT COUNT(*) AS n FROM messages WHERE status = 'spam'").first<{ n: number }>())?.n ?? 0) : 0;
  const { results: projectGroups } = await db.prepare("SELECT DISTINCT json_extract(fields_json, '$.group') AS name FROM entries WHERE type = 'project' AND deleted_at IS NULL AND json_extract(fields_json, '$.group') IS NOT NULL ORDER BY name LIMIT 6").all<{ name: string }>();
  const newMessages = can(session.user.role, "messages") ? ((await db.prepare("SELECT COUNT(*) AS n FROM messages WHERE status = 'new'").first<{ n: number }>())?.n ?? 0) : 0;
  const waitingComments = can(session.user.role, "messages") ? ((await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE status = 'waiting'").first<{ n: number }>())?.n ?? 0) : 0;
  return json({
    counts: counts?.results ?? [],
    media: media?.n ?? 0,
    mediaBytes: media?.bytes ?? 0,
    missingAlt: media?.missing_alt ?? 0,
    spamMessages,
    projectGroups: projectGroups.map((row) => row.name),
    newMessages,
    waitingComments,
    recent: recent?.results ?? [],
    messages: messages?.results ?? [],
    lastFailure: failed?.results[0] ?? null,
    liveVersion: live?.results[0] ?? null,
    site: { title: (await readSettings(db, "general")).title, origin: context.env.SITE_ORIGIN },
  });
}

/** Quick draft on the dashboard: a new post with a title and plain text, saved in one step. */
async function quickDraft(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  const body = asBody(await readJson(context.request, 40_000));
  const title = text(body, "title", { max: 300, optional: true });
  const bodyText = text(body, "body", { max: 20_000, optional: true });
  const section = (await readSettings(context.env.DB, "reading")).sections.find((item) => item.type === "post")?.path ?? null;
  const id = await createDraft(context.env.DB, "post", session.user.id, section);
  const entry = await getEntry(context.env.DB, id);
  if (!entry) throw notFound();
  await saveWorkingCopy(context.env.DB, entry, { ...entry, title, body_md: bodyText }, { tags: [], category: null }, entry.version, { userId: session.user.id, ...requestMeta(context), action: "entry_saved" });
  return json({ id }, 201);
}

export function inboxRoutes(router: Router<ApiContext>): void {
  router.get("/messages", listMessages);
  router.put("/messages/:id", updateMessage);
  router.delete("/messages/:id", deleteMessage);
  router.post("/messages/:id/spam", (context, params) => reclassifyMessage(context, params.id, "spam"));
  router.post("/messages/:id/not-spam", (context, params) => reclassifyMessage(context, params.id, "ham"));
  router.get("/dashboard", dashboard);
  router.post("/dashboard/quick-draft", quickDraft);
}
