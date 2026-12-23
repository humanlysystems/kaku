// The numbered pager every template theme places with {{> kaku/pagination}}: Newer, the page
// numbers and Older, as the Minimal list mocks draw them. Class names: pager, pager-newer,
// pager-older, pager-number (aria-current on the page shown), pager-gap and pager-off.

import { html, type SafeHtml } from "../../src/lib/html";
import type { Pagination } from "../../src/render/types";

const pagePath = (base: string, page: number): string => (page === 1 ? base : `${base === "/" ? "" : base}/page/${page}`);

/** Which page numbers to show: all of a short list, or the ends and the pages around the current one. */
function visiblePages(current: number, pages: number): (number | null)[] {
  const WINDOW = 1;
  const shown: (number | null)[] = [];
  for (let page = 1; page <= pages; page++) {
    const near = Math.abs(page - current) <= WINDOW || page === 1 || page === pages || pages <= 7;
    if (near) shown.push(page);
    else if (shown[shown.length - 1] !== null) shown.push(null);
  }
  return shown;
}

/** Newer, numbered pages and Older, at the shared core's addresses: base, base/page/2, and so on. */
export function numberedPagination(base: string, pagination: Pagination): SafeHtml {
  if (pagination.pages <= 1) return html``;
  const newer = pagination.previous ? html`<a class="pager-newer" rel="prev" href="${pagination.previous}">← Newer</a>` : html`<span class="pager-off" aria-hidden="true">← Newer</span>`;
  const older = pagination.next ? html`<a class="pager-older" rel="next" href="${pagination.next}">Older →</a>` : html`<span class="pager-off" aria-hidden="true">Older →</span>`;
  const numbers = visiblePages(pagination.page, pagination.pages).map((page) =>
    page === null
      ? html`<li><span class="pager-gap" aria-hidden="true">…</span></li>`
      : page === pagination.page
        ? html`<li><span class="pager-number" aria-current="page">${page}</span></li>`
        : html`<li><a class="pager-number" href="${pagePath(base, page)}" aria-label="Page ${page}">${page}</a></li>`,
  );
  return html`<nav class="pager" aria-label="Pages">${newer}<ol>${numbers}</ol>${older}</nav>`;
}
