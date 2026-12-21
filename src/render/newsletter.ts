// The newsletter signup form as themes receive it (themes/shared/forms.ts draws it), and the notices
// its handler (src/forms/newsletter.ts) sends the visitor back to. As with the comment and contact
// forms, a notice shows by fragment (`:target`), so the static page never reflects anything typed.

import type { FormErrorCode } from "./comments";
import type { FormNotice, NewsletterFormData } from "./types";

export const NEWSLETTER_FORM_ACTION = "/_kaku/forms/newsletter";

/** The codes the newsletter handler can answer with; the comment-only ones never apply. */
export const NEWSLETTER_ERROR_CODES = ["invalid", "turnstile_failed", "rate_limited", "unavailable"] as const satisfies readonly FormErrorCode[];
export type NewsletterErrorCode = (typeof NEWSLETTER_ERROR_CODES)[number];

const ERROR_TEXT: Record<NewsletterErrorCode, string> = {
  invalid: "Check the email address, then try again.",
  turnstile_failed: "The bot check did not pass. Try again.",
  rate_limited: "Too many tries from your network. Wait a few minutes and try again.",
  unavailable: "Signing up isn’t working right now. Try again later.",
};

export const newsletterNoticeIds = {
  sent: "newsletter-sent",
  error: (code: NewsletterErrorCode) => `newsletter-error-${code}`,
} as const;

export const NEWSLETTER_NOTICES: FormNotice[] = [
  { id: newsletterNoticeIds.sent, kind: "success", text: "Thanks. Check your inbox to confirm the subscription." },
  ...NEWSLETTER_ERROR_CODES.map((code): FormNotice => ({ id: newsletterNoticeIds.error(code), kind: "error", text: ERROR_TEXT[code] })),
];

export const newsletterFormData = (turnstileSiteKey: string): NewsletterFormData => ({
  action: NEWSLETTER_FORM_ACTION,
  turnstileSiteKey,
  note: "Your email goes to Buttondown, which sends the newsletter. Unsubscribe from any issue.",
  notices: NEWSLETTER_NOTICES,
});
