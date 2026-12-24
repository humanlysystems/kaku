// Messages › Comments: the waiting, published and spam folders, Approve, Reply, Mark as spam, Not
// spam and Delete, plus Erase a person's data (owners). Every change that alters what a post shows
// records a `comments` site operation, so the post's page is rebuilt in the next site version.

import type { ApiContext } from "./context";
import { auditFor, requireCapability, requireRecentSignIn } from "./context";
import { FORMS } from "../config";
import { readSettings } from "../db/settings";
import { reportToAkismet } from "../checks/run";
import type { CheckInput } from "../checks/types";
import { commentsChange, NO_SENDER } from "../forms/checks";
import { emailHash } from "../forms/common";
import { LAST_ERASE_KEY, writeSiteStateStatement } from "../db/site-state";
import { badRequest, conflict, json, notFound, readJson } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, email as emailField, text } from "../http/validate";
import { readBody } from "../content/body";
import type { EntryType } from "../content/entries";
import { noteLabel } from "../content/note";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import { sendJob, type RecordedOp } from "../publisher/ops";

const LISTED_STATUSES = ["waiting", "approved", "spam"] as const;
type ListedStatus = (typeof LISTED_STATUSES)[number];
const SEARCH_MAX = 100;
const REPLY_BODY_BYTES = 16_000;
const ERASE_BODY_BYTES = 2_000;

interface CommentListRow {
  id: string;
  entry_id: string;
  entry_type: EntryType | null;
  entry_title: string | null;
  /** Only a note's body is read: a note has no title, so its text stands in for one. */
  entry_note_body: string | null;
  entry_path: string | null;
  parent_id: string | null;
  name: string;
  email: string | null;
  body: string;
  status: string;
  spam_score: number | null;
  first_from_person: number;
  created_at: string;
  by_user: number;
}

// The same label the dashboard shows for a note (src/api/dashboard.ts); an empty note has none.
const noteTitle = (body: string | null): string => (body?.trim() ? noteLabel(readBody(body)) : "");

const toListedComment = (row: CommentListRow) => ({
  id: row.id,
  entryId: row.entry_id,
  // Null when the entry is gone; the admin then links as it does for a post.
  entryType: row.entry_type,
  entryTitle: row.entry_type === "note" ? noteTitle(row.entry_note_body) : (row.entry_title ?? ""),
  entryPath: row.entry_path ?? "",
  parentId: row.parent_id,
  name: row.name,
  email: row.email,
  body: row.body,
  status: row.status,
  spamScore: row.spam_score,
  firstFromPerson: row.first_from_person === 1,
  createdAt: row.created_at,
  byUser: row.by_user === 1,
});

const likePattern = (search: string) => `%${search.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

async function listComments(context: ApiContext): Promise<Response> {
  requireCapability(context, "messages");
  const params = context.url.searchParams;
  const status: ListedStatus = (LISTED_STATUSES as readonly string[]).includes(params.get("status") ?? "") ? (params.get("status") as ListedStatus) : "waiting";
  const page = Math.max(1, Math.min(10_000, Number.parseInt(params.get("page") ?? "1", 10) || 1));
  const search = (params.get("q") ?? "").trim().slice(0, SEARCH_MAX);
  const conditions = ["c.status = ?"];
  const bindings: unknown[] = [status];
  if (search) {
    conditions.push("(c.name LIKE ? ESCAPE '\\' OR COALESCE(c.email, '') LIKE ? ESCAPE '\\' OR c.body LIKE ? ESCAPE '\\')");
    bindings.push(likePattern(search), likePattern(search), likePattern(search));
  }
  const db = context.env.DB;
  // "First comment from this person": no other approved comment carries the same address and name
  // hashes (isKnownCommenter in src/forms/checks.ts). A comment with no address is always a first.
  const [rows, counts] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT c.id, c.entry_id, e.type AS entry_type, e.title AS entry_title, CASE WHEN e.type = 'note' THEN e.body_json END AS entry_note_body, e.public_path AS entry_path, c.parent_id, c.name, c.email, c.body, c.status, c.spam_score, c.created_at, c.user_id IS NOT NULL AS by_user,
          (c.email_hash IS NULL OR c.name_hash IS NULL OR NOT EXISTS (SELECT 1 FROM comments o WHERE o.email_hash = c.email_hash AND o.name_hash = c.name_hash AND o.status = 'approved' AND o.id != c.id)) AS first_from_person
         FROM comments c LEFT JOIN entries e ON e.id = c.entry_id WHERE ${conditions.join(" AND ")} ORDER BY c.created_at DESC, c.id LIMIT ? OFFSET ?`,
      )
      .bind(...bindings, FORMS.adminPageSize, (page - 1) * FORMS.adminPageSize),
    db.prepare("SELECT status, COUNT(*) AS n FROM comments WHERE status IN ('waiting', 'approved', 'spam') GROUP BY status"),
  ]);
  const countOf = (wanted: string) => Number((counts?.results ?? []).find((row) => row.status === wanted)?.n ?? 0);
  return json({
    comments: ((rows?.results ?? []) as unknown as CommentListRow[]).map(toListedComment),
    counts: { waiting: countOf("waiting"), approved: countOf("approved"), spam: countOf("spam") },
    page,
    pageSize: FORMS.adminPageSize,
  });
}

interface StoredCommentRow {
  id: string;
  entry_id: string;
  parent_id: string | null;
  depth: number;
  name: string;
  email: string | null;
  body: string;
  status: "waiting" | "approved" | "spam" | "deleted";
}

async function findComment(db: D1Database, id: string | undefined): Promise<StoredCommentRow> {
  const row = await db.prepare("SELECT id, entry_id, parent_id, depth, name, email, body, status FROM comments WHERE id = ?").bind(id ?? "").first<StoredCommentRow>();
  if (!row) throw notFound();
  return row;
}

/** True while the comment has this status: the guard for audit rows written beside a change of status. */
const stillHas = (id: string, status: StoredCommentRow["status"]) => ({ sql: "EXISTS (SELECT 1 FROM comments WHERE id = ? AND status = ?)", bindings: [id, status] });

/**
 * Moves a comment to a new status in one batch with the rebuild of its post when what visitors see
 * changes (it was, or becomes, approved). The update holds only while the status is still the one
 * read, so two people acting at once cannot record a change twice; its audit row has the same guard.
 */
async function moveComment(context: ApiContext, comment: StoredCommentRow, next: StoredCommentRow["status"], action: string): Promise<void> {
  const db = context.env.DB;
  const visibleChange = comment.status === "approved" || next === "approved";
  const change: RecordedOp | null = visibleChange ? commentsChange(db, comment.entry_id, context.session?.user.id ?? null) : null;
  const [, updated] = await db.batch([
    auditFor(context, { action, target: comment.id, outcome: "done" }, stillHas(comment.id, comment.status)),
    // was_public tells the clean-up that kept site versions still hold this comment.
    db.prepare("UPDATE comments SET was_public = CASE WHEN status = 'approved' THEN 1 ELSE was_public END, status = ?, discarded_at = NULL WHERE id = ? AND status = ?").bind(next, comment.id, comment.status),
    ...(change?.statements ?? []),
  ]);
  if ((updated?.meta.changes ?? 0) !== 1) throw conflict("This comment changed in the meantime. Reload and try again.");
  await sendJob(context.env, change?.jobId ?? null);
}

/** What Akismet is told when a person corrects it. The IP is never stored, so it is not sent. */
const commentCheckInput = (context: ApiContext, comment: StoredCommentRow): CheckInput => ({
  kind: "comment",
  id: comment.id,
  name: comment.name,
  email: comment.email,
  body: comment.body,
  ...NO_SENDER,
  permalink: context.env.SITE_ORIGIN,
});

async function approveComment(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "messages");
  const comment = await findComment(context.env.DB, params.id);
  if (comment.status === "approved") return json({ ok: true });
  if (comment.status !== "waiting") throw conflict("Only a waiting comment can be approved. Use Not spam for one in Spam.");
  await moveComment(context, comment, "approved", "comment_approved");
  return json({ ok: true });
}

async function markSpam(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "messages");
  const comment = await findComment(context.env.DB, params.id);
  if (comment.status === "spam") return json({ ok: true });
  if (comment.status === "deleted") throw notFound();
  await moveComment(context, comment, "spam", "comment_marked_spam");
  context.ctx.waitUntil(reportToAkismet(context.env, commentCheckInput(context, comment), "spam"));
  return json({ ok: true });
}

async function markNotSpam(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "messages");
  const comment = await findComment(context.env.DB, params.id);
  if (comment.status !== "spam") throw conflict("This comment is not in Spam.");
  await moveComment(context, comment, "approved", "comment_marked_not_spam");
  context.ctx.waitUntil(reportToAkismet(context.env, commentCheckInput(context, comment), "ham"));
  return json({ ok: true });
}

async function deleteComment(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "messages");
  const comment = await findComment(context.env.DB, params.id);
  if (comment.status === "deleted") throw notFound();
  // The row stays, so replies keep their place under "This comment was deleted"; its name and text
  // never reach a build input again (src/publisher/build.ts blanks them).
  await moveComment(context, comment, "deleted", "comment_deleted");
  return json({ ok: true });
}

/**
 * Where an owner's reply goes. It nests under the comment when the site's depth allows; otherwise
 * it goes beside it, under the nearest ancestor with room, as WordPress does.
 */
async function replyPlacement(db: D1Database, parent: StoredCommentRow, nestDepth: number): Promise<{ parentId: string | null; depth: number }> {
  let current: Pick<StoredCommentRow, "id" | "parent_id" | "depth"> | null = parent;
  while (current && current.depth + 1 >= nestDepth) {
    current = current.parent_id ? await db.prepare("SELECT id, parent_id, depth FROM comments WHERE id = ?").bind(current.parent_id).first<Pick<StoredCommentRow, "id" | "parent_id" | "depth">>() : null;
  }
  return current ? { parentId: current.id, depth: current.depth + 1 } : { parentId: null, depth: 0 };
}

async function replyToComment(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "messages");
  const body = text(asBody(await readJson(context.request, REPLY_BODY_BYTES)), "body", { min: 1, max: FORMS.bodyChars });
  const db = context.env.DB;
  const parent = await findComment(db, params.id);
  if (parent.status !== "waiting" && parent.status !== "approved") throw conflict("Reply to a waiting or published comment.");
  const [reading, general] = await Promise.all([readSettings(db, "reading"), readSettings(db, "general")]);
  const placement = await replyPlacement(db, parent, reading.comments.nestDepth);
  const id = randomId();
  const change = commentsChange(db, parent.entry_id, session.user.id);
  // Replying to a waiting comment approves it, so the reply never shows under a hidden comment.
  const statements = [
    ...(parent.status === "waiting"
      ? [
          auditFor(context, { action: "comment_approved", target: parent.id, outcome: "done" }, stillHas(parent.id, "waiting")),
          db.prepare("UPDATE comments SET status = 'approved' WHERE id = ? AND status = 'waiting'").bind(parent.id),
        ]
      : []),
    auditFor(context, { action: "comment_replied", target: `${parent.id}:${id}`, outcome: "done" }),
    // The reply is signed with the site's name, as "Reply as <site>" in the admin says; ip_hash is
    // empty because it was not sent by a visitor.
    db
      .prepare("INSERT INTO comments (id, entry_id, parent_id, depth, name, email, email_hash, body, user_id, status, spam_score, created_at, ip_hash) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, 'approved', NULL, ?, '')")
      .bind(id, parent.entry_id, placement.parentId, placement.depth, general.title.slice(0, FORMS.nameChars), body, session.user.id, nowIso()),
    ...change.statements,
  ];
  await db.batch(statements);
  await sendJob(context.env, change.jobId);
  return json({ id }, 201);
}

// ---------------------------------------------------------------------------------------------------
// Erase a person's data

interface ErasedCounts {
  comments: number;
  messages: number;
}

/**
 * Counts what is stored for an address. Deleted comments count too: Delete keeps a comment's name,
 * address and text for 30 days (only the build leaves them out), so they are still this person's data. A
 * comment erased before has neither address nor hash left, so it never counts twice.
 */
async function countForAddress(db: D1Database, address: string, hash: string): Promise<ErasedCounts> {
  const [comments, messages] = await db.batch<{ n: number }>([
    db.prepare("SELECT COUNT(*) AS n FROM comments WHERE email_hash = ? OR email = ?").bind(hash, address),
    db.prepare("SELECT COUNT(*) AS n FROM messages WHERE email_hash = ? OR email = ?").bind(hash, address),
  ]);
  return { comments: comments?.results[0]?.n ?? 0, messages: messages?.results[0]?.n ?? 0 };
}

/** POST, not GET, so the address travels in the body and never in a URL or a request log. */
async function previewErase(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const address = emailField(asBody(await readJson(context.request, ERASE_BODY_BYTES)), "email");
  return json(await countForAddress(context.env.DB, address, await emailHash(context.env, address)));
}

/**
 * Deletes every comment and contact message from an address, and the address itself. Comments keep
 * their rows as deleted, with name, address, text and the hashes that could link them cleared, so
 * replies from others stay in place. The audit row names the address only by its keyed hash. This
 * cannot be undone.
 *
 * Kept site versions still hold the erased comments, so the time of the erase is recorded and Make
 * live refuses every site version started before it (makeLive in src/api/publish.ts). Their files
 * in R2 go with them once the Publisher's clean-up drops those versions, within 30 days.
 */
async function erasePerson(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "settings");
  requireRecentSignIn(context);
  const address = emailField(asBody(await readJson(context.request, ERASE_BODY_BYTES)), "email");
  const db = context.env.DB;
  const hash = await emailHash(context.env, address);
  const counts = await countForAddress(db, address, hash);
  if (counts.comments === 0 && counts.messages === 0) throw badRequest("Nothing from that address was found.", { field: "email" });
  const { results: shown } = await db.prepare("SELECT DISTINCT entry_id FROM comments WHERE (email_hash = ? OR email = ?) AND status = 'approved'").bind(hash, address).all<{ entry_id: string }>();
  const changes = shown.map((row) => commentsChange(db, row.entry_id, session.user.id));
  await db.batch([
    db.prepare("UPDATE comments SET status = 'deleted', name = '', email = NULL, email_hash = NULL, name_hash = NULL, ip_hash = '', spam_score = NULL, body = '' WHERE email_hash = ? OR email = ?").bind(hash, address),
    db.prepare("DELETE FROM messages WHERE email_hash = ? OR email = ?").bind(hash, address),
    db.prepare("DELETE FROM sign_in_codes WHERE email_hash = ?").bind(hash),
    ...changes.flatMap((change) => change.statements),
    writeSiteStateStatement(db, LAST_ERASE_KEY, nowIso()),
    auditFor(context, { action: "person_erased", target: hash, outcome: "done" }),
  ]);
  for (const change of changes) await sendJob(context.env, change.jobId);
  return json(counts);
}

export function commentRoutes(router: Router<ApiContext>): void {
  router.get("/comments", listComments);
  router.post("/comments/:id/approve", approveComment);
  router.post("/comments/:id/reply", replyToComment);
  router.post("/comments/:id/spam", markSpam);
  router.post("/comments/:id/not-spam", markNotSpam);
  router.delete("/comments/:id", deleteComment);
  router.post("/erase/preview", previewErase);
  router.post("/erase", erasePerson);
}
