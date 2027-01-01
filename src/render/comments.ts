// Comments and the contact form as themes receive them; themes/shared/forms.ts draws them. Nothing
// needs a script: Reply and Cancel reply are labels for the form's parent_id radios, and the notices
// a form handler sends the visitor back to are shown by fragment (`:target`), so the static page
// never reflects anything typed.

import { escapeHtml, raw, type SafeHtml } from "../lib/html";
import { aiModelPhrase } from "../ai/providers";
import { DAY_MS } from "../config";
import type { AiProvider, SettingsGroups } from "../db/settings";
import type { FormCheckServices, StoredComment } from "./input";
import type { CommentsData, CommentView, ContactFormData, FormNotice, PublishedEntry } from "./types";

export const COMMENT_FORM_ACTION = "/_kaku/forms/comment";
export const CONTACT_FORM_ACTION = "/_kaku/forms/contact";
export const CONTACT_PAGE_PATH = "/contact";
/** The honeypot field. A person never sees it; a script that fills every field gives itself away. */
export const HONEYPOT_FIELD = "website";

/** Why a form was refused. Each code has a notice on the page, so the redirect carries only the code. */
export const FORM_ERROR_CODES = ["invalid", "turnstile_failed", "rate_limited", "closed", "too_deep", "unavailable"] as const;
export type FormErrorCode = (typeof FORM_ERROR_CODES)[number];

const ERROR_TEXT: Record<FormErrorCode, string> = {
  invalid: "Check the name, email and text, then try again.",
  turnstile_failed: "The bot check did not pass. Try again.",
  rate_limited: "Too many tries from your network. Wait a few minutes and try again.",
  closed: "Comments are closed on this post.",
  too_deep: "Replies cannot go any deeper here. Reply to an earlier comment instead.",
  unavailable: "This form isn’t working right now. Try again later.",
};

/** The fragment ids the handlers redirect to. */
export const noticeIds = {
  commentSent: "comment-sent",
  commentWaiting: "comment-waiting",
  commentError: (code: FormErrorCode) => `comment-error-${code}`,
  messageSent: "message-sent",
  messageError: (code: FormErrorCode) => `message-error-${code}`,
} as const;

const COMMENT_ONLY_ERRORS: ReadonlySet<FormErrorCode> = new Set(["closed", "too_deep"]);

export const COMMENT_NOTICES: FormNotice[] = [
  { id: noticeIds.commentSent, kind: "success", text: "Thanks. Your comment is up." },
  { id: noticeIds.commentWaiting, kind: "success", text: "Thanks. Your comment shows once it is approved." },
  ...FORM_ERROR_CODES.map((code): FormNotice => ({ id: noticeIds.commentError(code), kind: "error", text: ERROR_TEXT[code] })),
];

export const CONTACT_NOTICES: FormNotice[] = [
  { id: noticeIds.messageSent, kind: "success", text: "Thanks. Your message was sent." },
  ...FORM_ERROR_CODES.filter((code) => !COMMENT_ONLY_ERRORS.has(code)).map((code): FormNotice => ({ id: noticeIds.messageError(code), kind: "error", text: ERROR_TEXT[code] })),
];

const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/g;
const TRAILING_PUNCTUATION = /[.,;:!?)\]]+$/;

/** One line with its web addresses made into links. Everything else is escaped text. */
function linkedLine(line: string): string {
  let out = "";
  let last = 0;
  for (const match of line.matchAll(URL_IN_TEXT)) {
    const url = match[0].replace(TRAILING_PUNCTUATION, "");
    const start = match.index ?? 0;
    out += escapeHtml(line.slice(last, start));
    out += `<a href="${escapeHtml(url)}" rel="nofollow ugc noopener">${escapeHtml(url)}</a>`;
    last = start + url.length;
  }
  return out + escapeHtml(line.slice(last));
}

/** A comment's text as HTML: paragraphs at blank lines, line breaks kept, links marked as user content. */
export function commentBodyHtml(body: string): SafeHtml {
  const paragraphs = body.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/).filter((paragraph) => paragraph.trim() !== "");
  return raw(paragraphs.map((paragraph) => `<p>${paragraph.split("\n").map(linkedLine).join("<br>")}</p>`).join(""));
}

/** Whether a post takes new comments now: the site switch, the post's own switch and the close-after age. */
export function commentsOpen(settings: SettingsGroups["reading"]["comments"], postFields: Record<string, unknown>, publishedAt: string, now: number = Date.now()): boolean {
  if (!settings.enabled || postFields.comments === false) return false;
  if (settings.closeAfterDays === 0) return true;
  return Date.parse(publishedAt) + settings.closeAfterDays * DAY_MS > now;
}

/**
 * Builds the threads for one post. A reply whose parent is not shown (waiting or spam) is left out
 * with it; a deleted comment stays only while something under it is still shown.
 */
export function commentThreads(stored: readonly StoredComment[], maxDepth: number): CommentView[] {
  const byParent = new Map<string | null, StoredComment[]>();
  const ids = new Set(stored.map((comment) => comment.id));
  for (const comment of stored) {
    const parent = comment.parentId && ids.has(comment.parentId) ? comment.parentId : comment.parentId ? undefined : null;
    if (parent === undefined) continue;
    const siblings = byParent.get(parent);
    if (siblings) siblings.push(comment);
    else byParent.set(parent, [comment]);
  }
  const build = (parentId: string | null, depth: number): CommentView[] =>
    (byParent.get(parentId) ?? []).flatMap((comment): CommentView[] => {
      const children = build(comment.id, depth + 1);
      if (comment.deleted && children.length === 0) return [];
      return [
        {
          id: comment.id,
          parentId: comment.parentId,
          name: comment.deleted ? "" : comment.name,
          isAuthor: comment.byUser,
          bodyHtml: comment.deleted ? raw("") : commentBodyHtml(comment.body),
          createdAt: comment.createdAt,
          deleted: comment.deleted,
          canReply: !comment.deleted && depth + 1 < maxDepth,
          children,
        },
      ];
    });
  return build(null, 0);
}

const countShown = (threads: readonly CommentView[]): number => threads.reduce((total, comment) => total + (comment.deleted ? 0 : 1) + countShown(comment.children), 0);

const NO_CHECKS: FormCheckServices = { akismet: false, ai: false };

/**
 * Names the outside services that check a form's text and what each receives, as the privacy page
 * does (docs/design.md, "Spam protection"): Akismet gets everything it needs to judge, the site's AI
 * model only the name and the text. Null when neither is on.
 */
export function checkedByText(checks: FormCheckServices, item: "comment" | "message", aiProvider?: AiProvider): string | null {
  const parts: string[] = [];
  if (checks.akismet) parts.push(`Akismet checks ${item}s for spam and receives your name, email, IP address, browser and ${item}.`);
  if (checks.ai) parts.push(`${aiModelPhrase(aiProvider)} checks ${item}s for spam and receives your name and ${item}.`);
  return parts.length ? parts.join(" ") : null;
}

/** Posts and notes take comments; pages and projects never do (docs/design.md, "Comments"). */
export const takesComments = (type: string): boolean => type === "post" || type === "note";

/** What a post's or note's theme receives, or undefined when comments are off for the site or the entry. */
export function commentsData(entry: PublishedEntry, stored: readonly StoredComment[], settings: SettingsGroups["reading"]["comments"], turnstileSiteKey: string, now: number = Date.now(), checks: FormCheckServices = NO_CHECKS, aiProvider?: AiProvider): CommentsData | undefined {
  if (!takesComments(entry.type) || !settings.enabled || entry.fields.comments === false) return undefined;
  const threads = commentThreads(stored, settings.nestDepth);
  return {
    open: commentsOpen(settings, entry.fields, entry.publishedAt, now),
    count: countShown(threads),
    threads,
    maxDepth: settings.nestDepth,
    form: {
      action: COMMENT_FORM_ACTION,
      entryId: entry.id,
      turnstileSiteKey,
      notice: settings.holdFirst === "always" ? "Some comments wait for the author’s approval before they appear." : "Comments are checked for spam before they appear.",
      checkedBy: checkedByText(checks, "comment", aiProvider),
      notices: COMMENT_NOTICES,
    },
  };
}

export const contactFormData = (turnstileSiteKey: string, contactEmail: string, checks: FormCheckServices = NO_CHECKS, aiProvider?: AiProvider): ContactFormData => ({
  action: CONTACT_FORM_ACTION,
  turnstileSiteKey,
  showEmail: contactEmail || null,
  // Akismet receives the address too, so "only to reply" is true only while it is off.
  emailNote: checks.akismet ? "Your email is used to reply and, with Akismet, to check for spam." : "Your email is used only to reply.",
  checkedBy: checkedByText(checks, "message", aiProvider),
  notices: CONTACT_NOTICES,
});
