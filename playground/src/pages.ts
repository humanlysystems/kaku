// The pages shown when there is no copy to show: before the first one, after its time is up, and when
// a network has started too many.

import { ADMIN_HEADERS } from "../../src/http/headers";
import { htmlResponse } from "../../src/http/respond";
import { html } from "../../src/lib/html";
import { PLAYGROUND } from "./env";

/** Starts a fresh copy, from the ended page. Answers POST only. */
export const START_PATH = "/_playground/start";

interface Notice {
  status: number;
  title: string;
  text: string;
  /** The label of the button that starts a copy; none when that would be refused again. */
  start: string | null;
}

const NOTICES = {
  new: { status: 200, title: "Try Kaku", text: "This opens a sample site that only you can see. It is deleted after 30 minutes. No sign-up.", start: "Start a playground" },
  ended: { status: 410, title: "Your 30 minutes are up", text: "This playground and everything written in it has been deleted. Start a fresh one, or set up a Kaku that stays.", start: "Start a new playground" },
  busy: { status: 429, title: "Too many playgrounds from your network", text: "Try again in an hour, or set up a Kaku that stays.", start: null },
  failed: { status: 503, title: "The playground could not start", text: "Something went wrong on our side. Try again.", start: "Try again" },
} as const satisfies Record<string, Notice>;

export function noticePage(kind: keyof typeof NOTICES): Response {
  const { status, title, text, start } = NOTICES[kind];
  const page = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="icon" href="/favicon.ico">
<link rel="stylesheet" href="/_playground/page.css">
</head>
<body>
<main>
<img src="/apple-touch-icon.png" width="56" height="56" alt="Kaku">
<h1>${title}</h1>
<p>${text}</p>
<div class="actions">
<a class="primary" href="${PLAYGROUND.getKakuUrl}">Get Kaku</a>
${start === null ? "" : html`<form method="post" action="${START_PATH}"><button type="submit">${start}</button></form>`}
</div>
</main>
</body>
</html>`;
  return htmlResponse(page, status, { ...ADMIN_HEADERS });
}
