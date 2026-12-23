// The pages shown when there is no copy to show: before the first one, after its time is up, and when
// one cannot start. A page that starts a copy carries the Turnstile check the start needs.

import { ADMIN_HEADERS } from "../../src/http/headers";
import { htmlResponse } from "../../src/http/respond";
import { html } from "../../src/lib/html";
import { PLAYGROUND } from "./env";

/** Starts a copy once the bot check has passed. Answers POST only. */
export const START_PATH = "/_playground/start";

/** The field Turnstile adds to the form with its token. */
export const TURNSTILE_FIELD = "cf-turnstile-response";

interface Notice {
  status: number;
  title: string;
  text: string;
  /** The label of the button that starts a copy; none when that would be refused again. */
  start: string | null;
}

const NOTICES = {
  new: { status: 200, title: "Try Kaku", text: "This opens a sample site that only you can see. It is deleted after 30 minutes. No sign-up.", start: "Start a playground" },
  ended: { status: 410, title: "Your 30 minutes are up", text: "This playground and everything written in it has been deleted. Each network gets one playground a day, so come back tomorrow, or set up a Kaku that stays.", start: null },
  daily: { status: 429, title: "You have had today’s playground", text: "Each network gets one playground a day. Come back tomorrow, or set up a Kaku that stays.", start: null },
  busy: { status: 429, title: "The playground is busy", text: "Many people are trying Kaku right now. Try again in a few minutes, or set up a Kaku that stays.", start: "Try again" },
  botCheck: { status: 400, title: "The bot check did not pass", text: "Try again. If it keeps failing, set up a Kaku of your own instead.", start: "Try again" },
  failed: { status: 503, title: "The playground could not start", text: "Something went wrong on our side. Try again.", start: "Try again" },
} as const satisfies Record<string, Notice>;

export type NoticeKind = keyof typeof NOTICES;

/**
 * `siteKey` draws the Turnstile widget in the start form; `autoStart` submits the form as soon as the
 * check passes, for a person who pressed Try Kaku and expects to land in the admin.
 */
export function noticePage(kind: NoticeKind, options: { siteKey?: string | undefined; autoStart?: boolean } = {}): Response {
  const { status, title, text, start } = NOTICES[kind];
  const { siteKey, autoStart = false } = options;
  const startForm =
    start === null
      ? ""
      : html`<form method="post" action="${START_PATH}" class="start"${autoStart ? html` data-auto-start` : ""}>${siteKey ? html`<div class="cf-turnstile" data-sitekey="${siteKey}" data-action="${PLAYGROUND.startAction}" data-appearance="interaction-only" data-callback="playgroundCheckPassed" data-expired-callback="playgroundCheckExpired"></div>` : ""}<button type="submit"${siteKey ? html` disabled` : ""}>${start}</button></form>`;
  const page = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="icon" href="/favicon.ico">
<link rel="stylesheet" href="/_playground/page.css">
${start !== null && siteKey ? html`<script src="/_playground/start.js"></script><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ""}
</head>
<body>
<main>
<img src="/apple-touch-icon.png" width="56" height="56" alt="Kaku">
<h1>${title}</h1>
<p>${text}</p>
<div class="actions">
<a class="primary" href="${PLAYGROUND.getKakuUrl}">Get Kaku</a>
${startForm}
</div>
</main>
</body>
</html>`;
  return htmlResponse(page, status, { ...ADMIN_HEADERS });
}
