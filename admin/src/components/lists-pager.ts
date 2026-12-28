// The footer under a long list (PostsPaged mockup): the range shown, page links with gaps, and how
// many rows a page shows.

import { h, s, uid } from "../dom";
import { href } from "../router";

/** Admin lists show 10, 25, 50 or 100 rows a page (docs/design.md, "Admin at /ctrl"). */
export const PER_PAGE_CHOICES = [10, 25, 50, 100] as const;
export const DEFAULT_PER_PAGE = PER_PAGE_CHOICES[0];
/** Page links on each side of the current page before a gap. */
const PAGES_AROUND_CURRENT = 2;

export interface PagerOptions {
  total: number;
  page: number;
  perPage: number;
  /** Plural noun for the range line: "posts". */
  noun: string;
  /** Accessible name of the page links: "Pages of posts". */
  label: string;
  /** The admin path of a page, for real links that open in a new tab too. */
  pathFor: (page: number) => string;
  onPage: (page: number) => void;
  /** Left out where the page size is fixed, such as Media. */
  onPerPage?: (perPage: number) => void;
}

const chevron = (d: string) => s("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.2, "aria-hidden": "true" }, s("path", { d }));

/**
 * The page to show in place of one past the end, or null: the last entry on the last page was removed, or an old
 * address was opened. Without it the list would say it is empty.
 */
export const pageInstead = (list: { total: number; pageSize: number }, shown: number, page: number): number | null => (shown === 0 && list.total > 0 && page > 1 ? Math.ceil(list.total / list.pageSize) : null);

/** Page numbers to show: the first, the last and a few around the current one; null marks a gap. */
export function pageWindow(current: number, last: number): (number | null)[] {
  const pages: (number | null)[] = [];
  for (let page = 1; page <= last; page++) {
    const near = Math.abs(page - current) <= PAGES_AROUND_CURRENT;
    if (page === 1 || page === last || near) pages.push(page);
    else if (pages[pages.length - 1] !== null) pages.push(null);
  }
  return pages;
}

function pageLink(options: PagerOptions, page: number, content: (Node | string)[], attributes: Record<string, string>): HTMLElement {
  return h(
    "a",
    {
      ...attributes,
      href: href(options.pathFor(page)),
      onclick: (event: MouseEvent) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        options.onPage(page);
      },
    },
    content,
  );
}

function stepLink(options: PagerOptions, page: number, enabled: boolean, label: string, content: (Node | string)[]): HTMLElement {
  if (!enabled) return h("span", { class: ["pg", "pg-step", "pg-off"], "aria-hidden": "true" }, content);
  return pageLink(options, page, content, { class: "pg pg-step", "aria-label": label });
}

function perPageSelect(options: PagerOptions, onPerPage: (perPage: number) => void): HTMLElement {
  const id = uid("per-page");
  const select = h("select", { id, class: ["inp", "lists-per-page"], dataset: { viewOnly: "" }, onchange: () => onPerPage(Number(select.value)) }, PER_PAGE_CHOICES.map((choice) => h("option", { value: String(choice), selected: choice === options.perPage }, String(choice))));
  return h("span", { class: "lists-inline-field" }, h("label", { for: id }, "Show"), select, h("span", { "aria-hidden": "true" }, "per page"));
}

/** The pager, or null when everything fits on one page of the smallest size. */
export function pager(options: PagerOptions): HTMLElement | null {
  const smallest = options.onPerPage ? PER_PAGE_CHOICES[0] : options.perPage;
  if (options.total <= smallest) return null;
  const last = Math.max(1, Math.ceil(options.total / options.perPage));
  const first = Math.min(options.total, (options.page - 1) * options.perPage + 1);
  const end = Math.min(options.total, options.page * options.perPage);
  const numbers = pageWindow(options.page, last).map((page) =>
    page === null
      ? h("span", { class: "pg-gap", "aria-hidden": "true" }, "…")
      : pageLink(options, page, [String(page)], { class: "pg", "aria-label": page === options.page ? `Page ${page}, current page` : `Page ${page}`, ...(page === options.page ? { "aria-current": "page" } : {}) }),
  );
  return h(
    "div",
    { class: "lists-pager" },
    h("span", { class: "lists-range", "aria-live": "polite" }, `${first}–${end} of ${options.total} ${options.noun}`),
    last > 1
      ? h(
          "nav",
          { class: "lists-pages", "aria-label": options.label },
          stepLink(options, options.page - 1, options.page > 1, "Previous page", [chevron("m15 18-6-6 6-6"), h("span", {}, "Previous")]),
          numbers,
          stepLink(options, options.page + 1, options.page < last, "Next page", [h("span", {}, "Next"), chevron("m9 18 6-6-6-6")]),
        )
      : h("span"),
    options.onPerPage ? perPageSelect(options, options.onPerPage) : null,
  );
}
