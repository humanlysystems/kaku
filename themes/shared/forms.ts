// The markup every theme uses for comments, the contact form, the newsletter signup and the support
// button. Each form posts
// the same fields the shared core's handlers read (src/render/comments.ts), so the themes differ only
// in their stylesheets: each sets the --form-* variables and its own type for the shared rules in
// ./forms-style.ts. Nothing here needs a script. Reply and Cancel reply are labels for the form's
// parent_id radios, and a notice shows when the handler's redirect targets its id (`:target`).
//
// src/render/comments.ts keeps its own field, Turnstile and honeypot helpers private, so the field
// names come from its exported constants and the markup repeats the core's attributes.

import { html, type SafeHtml } from "../../src/lib/html";
import { HONEYPOT_FIELD } from "../../src/render/comments";
import type { CommentsData, CommentView, ContactFormData, FormNotice, NewsletterFormData, PageContext, SiteData } from "../../src/render/types";

/** Turnstile draws its widget in light or dark; a theme picks the one that sits on its background. */
export type TurnstileTheme = "light" | "dark" | "auto";

const TURNSTILE_SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js";

// The public CSP allows scripts from challenges.cloudflare.com, and the page carrying a form is the
// only one that loads this one.
// A preview draws the form without a key: nothing is sent from it, so there is nobody to check.
const turnstileWidget = (siteKey: string, action: "comment" | "contact" | "newsletter", theme: TurnstileTheme): SafeHtml =>
  siteKey === "" ? html`` : html`<div class="cf-turnstile form-turnstile" data-sitekey="${siteKey}" data-action="${action}" data-theme="${theme}"></div><script src="${TURNSTILE_SCRIPT_URL}" async defer></script>`;

/** The field a script fills and a person never sees: kept out of sight and out of the tab order. */
const honeypot = (): SafeHtml =>
  html`<p class="form-honeypot" aria-hidden="true"><label>Leave this empty <input type="text" name="${HONEYPOT_FIELD}" tabindex="-1" autocomplete="off"></label></p>`;

/** Every notice a handler can send the visitor back to, each hidden until the address targets it. */
const noticeList = (notices: readonly FormNotice[]): SafeHtml =>
  html`<div class="form-notices">${notices.map((notice) => html`<p class="form-notice form-notice-${notice.kind}" id="${notice.id}" role="${notice.kind === "error" ? "alert" : "status"}">${notice.text}</p>`)}</div>`;

/** Which outside services check what the visitor sends, under the button, before they send it. */
const checkedByNote = (text: string | null): SafeHtml | "" => (text ? html`<p class="form-note form-checked-by">${text}</p>` : "");

const field = (label: SafeHtml | string, control: SafeHtml): SafeHtml => html`<label class="form-field"><span class="field-label">${label}</span>${control}</label>`;

const commentCountHeading = (count: number): string => (count === 0 ? "Comments" : count === 1 ? "1 comment" : `${count} comments`);

function commentMeta(context: PageContext, comment: CommentView, parentDeleted: boolean): SafeHtml {
  const deletedParent = parentDeleted ? html`<span class="comment-parent-deleted">Replying to a deleted comment</span> · ` : "";
  const badge = comment.isAuthor ? html` <span class="comment-badge">Author</span>` : "";
  return html`<p class="comment-meta">${deletedParent}<strong class="comment-name">${comment.name}</strong>${badge} · <time datetime="${comment.createdAt}" data-relative>${context.formatDate(comment.createdAt)}</time></p>`;
}

/**
 * One comment and its replies. A deleted comment keeps its place with a short note so its replies
 * still read as replies, each marked as answering a deleted comment.
 */
function commentItem(context: PageContext, comment: CommentView, parentDeleted: boolean): SafeHtml {
  const replies = comment.children.length ? html`<ol class="comment-replies">${comment.children.map((child) => commentItem(context, child, comment.deleted))}</ol>` : "";
  if (comment.deleted) return html`<li class="comment comment-deleted" id="comment-${comment.id}"><p class="comment-deleted-note">This comment was deleted.</p>${replies}</li>`;
  const reply = comment.canReply ? html`<label class="comment-reply" for="reply-to-${comment.id}">Reply<span class="visually-hidden"> to ${comment.name}</span></label>` : "";
  return html`<li class="comment${comment.isAuthor ? " comment-by-author" : ""}" id="comment-${comment.id}">${commentMeta(context, comment, parentDeleted)}<div class="comment-body">${comment.bodyHtml}</div>${reply}${replies}</li>`;
}

/** A radio and its title for each comment that takes replies, in page order. */
function replyChoices(threads: readonly CommentView[]): SafeHtml[] {
  return threads.flatMap((comment) => [
    ...(comment.canReply ? [html`<input class="reply-radio visually-hidden" type="radio" name="parent_id" value="${comment.id}" id="reply-to-${comment.id}"><label class="reply-title" for="reply-to-${comment.id}">Reply to ${comment.name}</label>`] : []),
    ...replyChoices(comment.children),
  ]);
}

/**
 * The form's heading doubles as the parent_id radio group: the checked radio's title shows ("Leave
 * a comment" or "Reply to <name>"), so a Reply label anywhere on the page turns the form into a reply
 * and Cancel reply turns it back.
 */
function commentFormHead(threads: readonly CommentView[]): SafeHtml {
  return html`<div class="comment-form-head"><h2 class="comment-form-title"><input class="reply-radio visually-hidden" type="radio" name="parent_id" value="" id="reply-to-none" checked><label class="reply-title" for="reply-to-none">Leave a comment</label>${replyChoices(threads)}</h2><label class="comment-cancel-reply" for="reply-to-none">Cancel reply</label></div>`;
}

function commentForm(data: CommentsData, turnstileTheme: TurnstileTheme): SafeHtml {
  return html`<form class="comment-form" id="comment-form" method="post" action="${data.form.action}">
<input type="hidden" name="entry_id" value="${data.form.entryId}">
${commentFormHead(data.threads)}
<div class="form-row">${field("Name", html`<input id="comment-name" name="name" required maxlength="80" autocomplete="name">`)}${field(html`Email <span class="field-hint">(not shown)</span>`, html`<input id="comment-email" name="email" type="email" maxlength="254" autocomplete="email">`)}</div>
${field("Comment", html`<textarea id="comment-body" name="body" required maxlength="5000" rows="5"></textarea>`)}
${honeypot()}${turnstileWidget(data.form.turnstileSiteKey, "comment", turnstileTheme)}
<div class="form-actions"><button class="form-button" type="submit">Post comment</button><span class="form-note">${data.form.notice}</span></div>
${checkedByNote(data.form.checkedBy)}
</form>`;
}

/**
 * The form behind its pill. On a phone the same pill also opens the list, so its words name both; the
 * stylesheet shows one label at a time (./forms-style.ts, "Pill").
 */
function commentFormBox(data: CommentsData, turnstileTheme: TurnstileTheme): SafeHtml {
  const label = data.threads.length ? html`<span class="pill-wide">Leave a comment</span><span class="pill-narrow">Read and leave comments</span>` : "Leave a comment";
  return html`<details class="comment-form-box"><summary class="comment-pill">${label}</summary>${commentForm(data, turnstileTheme)}</details>`;
}

/**
 * A post's comments: the count, the threads, the notices and the form behind its pill, or "Comments
 * are closed." once the post is past the close-after age. The notices stay outside the pill's box, so
 * the answer to a sent form shows whether the box is open or not. The id keeps the shared core from
 * adding its own.
 */
export function commentsSection(context: PageContext, data: CommentsData, turnstileTheme: TurnstileTheme): SafeHtml {
  const list = data.threads.length ? html`<ol class="comment-list">${data.threads.map((comment) => commentItem(context, comment, false))}</ol>` : "";
  const form = data.open ? commentFormBox(data, turnstileTheme) : html`<p class="comments-closed">Comments are closed.</p>`;
  return html`<section class="comments${data.open && data.threads.length ? " comments-folded" : ""}" id="comments" aria-labelledby="comments-title"><h2 class="comments-title" id="comments-title">${commentCountHeading(data.count)}</h2>${list}${noticeList(data.form.notices)}${form}</section>`;
}

/** The contact form on the page at /contact, with the site's address beside it when the owner shows one. */
export function contactForm(data: ContactFormData, turnstileTheme: TurnstileTheme, sendLabel = "Send message"): SafeHtml {
  const email = data.showEmail ? html`<p class="contact-email">Or write to <a href="mailto:${data.showEmail}">${data.showEmail}</a>.</p>` : "";
  return html`<form class="contact-form" id="contact-form" method="post" action="${data.action}" aria-label="Contact">
${noticeList(data.notices)}
<div class="form-row">${field("Name", html`<input id="contact-name" name="name" required maxlength="80" autocomplete="name">`)}${field("Email", html`<input id="contact-email" name="email" type="email" required maxlength="254" autocomplete="email">`)}</div>
${field("Message", html`<textarea id="contact-body" name="body" required maxlength="5000" rows="7"></textarea>`)}
${honeypot()}${turnstileWidget(data.turnstileSiteKey, "contact", turnstileTheme)}
<div class="form-actions"><button class="form-button" type="submit">${sendLabel}</button><span class="form-note">${data.emailNote}</span></div>
${checkedByNote(data.checkedBy)}
${email}
</form>`;
}

/**
 * The support button at the end of a post, after the text and above the tags, when Integrations has
 * it on and set to end every post. The address is already checked to be https when the build reads it.
 */
export function supportButton(site: SiteData): SafeHtml | "" {
  const support = site.support;
  if (!support || support.placement !== "end-of-post") return "";
  return html`<p class="support"><a class="support-link support-${support.provider}" href="${support.url}" rel="noopener">${support.buttonText}</a></p>`;
}

function newsletterForm(context: PageContext, data: NewsletterFormData, turnstileTheme: TurnstileTheme): SafeHtml {
  return html`<form class="newsletter" id="newsletter" method="post" action="${data.action}" aria-labelledby="newsletter-title">
<h2 class="newsletter-title" id="newsletter-title">Get new posts by email</h2>
${noticeList(data.notices)}
<input type="hidden" name="page" value="${context.path}">
<div class="newsletter-row">${field("Email", html`<input id="newsletter-email" name="email" type="email" required maxlength="254" autocomplete="email">`)}<button class="form-button" type="submit">Subscribe</button></div>
${honeypot()}${turnstileWidget(data.turnstileSiteKey, "newsletter", turnstileTheme)}
<p class="form-note">${data.note}</p>
</form>`;
}

/**
 * The newsletter signup, at the end of a post (after the support button) and at the end of the home
 * page, when Integrations has it on. The page it sits on travels in a hidden field so the handler can
 * send the visitor back there with a notice.
 */
export function newsletterSignup(context: PageContext, turnstileTheme: TurnstileTheme): SafeHtml | "" {
  return context.site.newsletter ? newsletterForm(context, context.site.newsletter, turnstileTheme) : "";
}
