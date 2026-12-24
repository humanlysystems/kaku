// POST /_kaku/forms/comment: a comment from the plain HTML form under a post. Spam is stopped in
// layers (docs/design.md, "Comments"): Turnstile, the hidden field and the per-visitor limit always
// run here; the first-comment hold decides whether it waits; the optional checks run afterwards.

import { FORMS } from "../config";
import { readSettings } from "../db/settings";
import { userAgent } from "../http/request";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import { sendJob } from "../publisher/ops";
import { commentsOpen, type FormErrorCode, noticeIds, takesComments } from "../render/comments";
import { checksOnFor, commentsChange, isKnownCommenter, senderFor } from "./checks";
import { queueChecks } from "./checks-queue";
import { emailHash, formEmail, formFailureResponse, formText, gateChecks, honeypotFilled, nameHash, plainResponse, readFormBody, requestIp, seeOther } from "./common";
import { isSpamNetwork, networkHash } from "./network";
import { auditStatement } from "../db/audit";

const ID_PATTERN = /^[0-9a-f]{32}$/;

interface CommentTarget {
  path: string;
  type: string;
  fields: Record<string, unknown>;
  publishedAt: string;
}

/** The post as visitors see it now: the publication the live state points at. Null when it is not published. */
async function publishedTarget(db: D1Database, entryId: string): Promise<CommentTarget | null> {
  const row = await db
    .prepare("SELECT json_extract(data_json, '$.path') AS path, json_extract(data_json, '$.type') AS type, json_extract(data_json, '$.fields_json') AS fields_json, json_extract(data_json, '$.published_at') AS published_at FROM entry_publications WHERE id = (SELECT json_extract(value_json, '$') FROM published_state WHERE key = ?)")
    .bind(`entry:${entryId}`)
    .first<{ path: string; type: string; fields_json: string | null; published_at: string }>();
  if (!row) return null;
  let fields: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.fields_json ?? "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) fields = parsed as Record<string, unknown>;
  } catch {
    // Unreadable fields count as none, which leaves comments on unless the site turned them off.
  }
  return { path: row.path, type: row.type, fields, publishedAt: row.published_at };
}

interface ValidComment {
  name: string;
  email: string;
  body: string;
  parentId: string | null;
  depth: number;
}

/** Validates the visitor's fields and the reply target. Returns the comment or the refusal code. */
async function validComment(db: D1Database, form: URLSearchParams, entryId: string, nestDepth: number): Promise<ValidComment | FormErrorCode> {
  const name = formText(form, "name", { min: 1, max: FORMS.nameChars });
  const email = formEmail(form, false);
  const body = formText(form, "body", { min: 1, max: FORMS.bodyChars });
  if (name === null || email === null || body === null) return "invalid";
  const parentId = (form.get("parent_id") ?? "").trim();
  if (parentId === "") return { name, email, body, parentId: null, depth: 0 };
  if (!ID_PATTERN.test(parentId)) return "invalid";
  const parent = await db.prepare("SELECT depth FROM comments WHERE id = ? AND entry_id = ? AND status = 'approved'").bind(parentId, entryId).first<{ depth: number }>();
  if (!parent) return "invalid";
  // nestDepth counts levels including top-level comments, so depths run from 0 to nestDepth - 1.
  if (parent.depth + 1 >= nestDepth) return "too_deep";
  return { name, email, body, parentId, depth: parent.depth + 1 };
}

/** The method, origin and declared size are already checked (cheapFormRefusal in src/app.ts). */
export async function handleCommentForm(request: Request, env: Env): Promise<Response> {
  let form: URLSearchParams;
  try {
    form = await readFormBody(request, env);
  } catch (error) {
    return formFailureResponse(error);
  }
  const entryId = (form.get("entry_id") ?? "").trim();
  const target = ID_PATTERN.test(entryId) ? await publishedTarget(env.DB, entryId) : null;
  if (!target || !takesComments(target.type)) return plainResponse(404, "There is no post here to comment on.");
  const refuse = (code: FormErrorCode) => seeOther(`${target.path}?comment-error=${code}#${noticeIds.commentError(code)}`);

  const ip = requestIp(request);
  const gate = await gateChecks(env, form, "comment", "comment", ip);
  if (gate) return refuse(gate);
  // The hidden field was filled: answered like a held comment so a script learns nothing, and not stored.
  if (honeypotFilled(form)) return seeOther(`${target.path}?comment=waiting#${noticeIds.commentWaiting}`);

  const settings = (await readSettings(env.DB, "reading")).comments;
  if (!commentsOpen(settings, target.fields, target.publishedAt)) return refuse("closed");
  const comment = await validComment(env.DB, form, entryId, settings.nestDepth);
  if (typeof comment === "string") return refuse(comment);

  const id = randomId();
  const hashedEmail = comment.email ? await emailHash(env, comment.email) : null;
  const hashedName = await nameHash(env, comment.name);
  const integrations = await readSettings(env.DB, "integrations");
  const checksOn = checksOnFor(integrations, "comment");
  const knownCommenter = await isKnownCommenter(env.DB, hashedEmail, hashedName, id);
  const held = settings.holdFirst === "always" && !knownCommenter;
  // With no optional check switched on, Kaku's own checks above are the spam checks, so a comment
  // the hold lets through goes up now. With one on, it waits for the verdict (checkComment, from the
  // checks queue).
  const network = await networkHash(env, ip);
  // Someone with an approved comment keeps their standing on a network a spammer shares.
  const spam = !knownCommenter && (await isSpamNetwork(env.DB, network));
  const publishNow = !held && !checksOn && !spam;
  const now = nowIso();
  const insert = env.DB.prepare("INSERT INTO comments (id, entry_id, parent_id, depth, name, email, email_hash, name_hash, body, user_id, status, spam_score, created_at, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)").bind(
    id,
    entryId,
    comment.parentId,
    comment.depth,
    comment.name,
    comment.email || null,
    hashedEmail,
    hashedName,
    comment.body,
    spam ? "spam" : publishNow ? "approved" : "waiting",
    now,
    spam ? "" : network,
  );
  const change = publishNow ? commentsChange(env.DB, entryId, null) : null;
  const spamRecord = spam ? [auditStatement(env.DB, { userId: null, action: "comment_marked_spam", target: `${id}:network`, outcome: "done" })] : [];
  await env.DB.batch([insert, ...spamRecord, ...(change?.statements ?? [])]);
  if (change) await sendJob(env, change.jobId);
  // The visitor of a comment that went to Spam sees the same "waiting" answer as anyone else.
  if (checksOn && !spam) await queueChecks(env, [{ task: "check_comment", id, sender: senderFor(integrations, "comment", { ip, userAgent: userAgent(request) }) }]);
  return seeOther(publishNow ? `${target.path}?comment=sent#${noticeIds.commentSent}` : `${target.path}?comment=waiting#${noticeIds.commentWaiting}`);
}
