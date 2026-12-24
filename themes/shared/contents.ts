// The contents list Kaku draws for {{> kaku/contents}}, as in docs/design/themes/MinimalPostContents
// and MinimalPostContentsPhone. One markup serves both: a <details> that starts open, so a phone can
// fold it away, and that a wide screen shows as a list beside the text with its summary as the heading.
// Kaku's contents script (src/lib/contents-script.ts) marks the link to the heading being read with
// aria-current="location"; without it the list is a plain list of links. Class names: contents,
// contents-box, contents-summary, contents-title, contents-count, contents-chevron and contents-list.

import { html, raw, type SafeHtml } from "../../src/lib/html";
import type { ContentsItem } from "../../src/render/types";

const CHEVRON = raw('<svg class="contents-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg>');

/** The list, or nothing for a post without one. Every id is a slug from headingId, so it is safe in an address. */
export function contentsList(items: readonly ContentsItem[]): SafeHtml {
  if (items.length === 0) return html``;
  const links = items.map((item) => html`<li><a href="#${item.id}">${item.text}</a></li>`);
  return html`<nav class="contents" aria-labelledby="contents-title"><details class="contents-box" open><summary class="contents-summary"><h2 class="contents-title" id="contents-title">Contents</h2><span class="contents-count">${items.length} ${items.length === 1 ? "section" : "sections"}${CHEVRON}</span></summary><ol class="contents-list">${links}</ol></details></nav>`;
}
