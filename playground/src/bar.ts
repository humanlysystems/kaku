// The bar the playground adds to every page of a copy: the time left, Start over and Get Kaku, and on
// the published site a way back to the admin.

import { html, type SafeHtml } from "../../src/lib/html";
import { MINUTE_MS } from "../../src/config";
import { PLAYGROUND } from "./env";

export const START_PATH = "/_playground/start";

export interface BarFacts {
  leftMs: number;
  /** Set on the published site: where the admin is. */
  adminPath: string | null;
}

export const minutesLeft = (leftMs: number): string => `${Math.max(1, Math.ceil(leftMs / MINUTE_MS))} min left`;

const bar = ({ leftMs, adminPath }: BarFacts): SafeHtml => html`<div class="pg-bar" role="region" aria-label="Playground" data-left-ms="${String(leftMs)}">
<span class="pg-text">Playground <span class="pg-quiet">· <span class="pg-long">only you can see this · </span><span class="pg-left">${minutesLeft(leftMs)}</span></span></span>
${adminPath === null ? "" : html`<a href="${adminPath}"><span class="pg-long">Back to admin</span><span class="pg-short">Admin</span></a>`}
<form method="post" action="${START_PATH}" class="${adminPath === null ? "" : "pg-long"}"><button type="submit">Start over</button></form>
<a class="pg-get" href="${PLAYGROUND.getKakuUrl}">Get Kaku</a>
</div>`;

/** Adds the bar to an HTML page. Its style and script are files, so the page's own policy allows them. */
export const withBar = (page: Response, facts: BarFacts): Response =>
  new HTMLRewriter()
    .onDocument({
      end(end) {
        end.append(`<link rel="stylesheet" href="/_playground/bar.css"><script src="/_playground/bar.js" defer></script>${String(bar(facts))}`, { html: true });
      },
    })
    .transform(page);
