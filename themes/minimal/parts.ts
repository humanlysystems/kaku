// The frame every Minimal page shares: skip link, header with the round site mark, the header menu
// (inline, in a side column, or behind a Menu button on phones), and the footer with the footer menu,
// feed, social links and the credit line. Plus small pieces several templates use.

import { html, raw, safeUrl, type SafeHtml } from "../../src/lib/html";
import { menuList } from "../../src/render/document";
import type { MenuLink, PageContext, Pagination, PublishedEntry } from "../../src/render/types";
import { privacyLinks } from "../shared/privacy";

/** An entry's own address; entry paths are site paths, so the fallback is only a guard. */
export const entryHref = (entry: PublishedEntry): string => safeUrl(entry.path) ?? "/";

/** One or two letters from the site title for the round mark, as in the header of every mock. */
function initials(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toUpperCase();
}

function siteMark(context: PageContext): SafeHtml {
  const { site } = context;
  const inner = site.icon ? html`<img src="${site.icon.url}" alt="" width="32" height="32">` : initials(site.title);
  return html`<a class="site-mark" href="/" aria-label="${site.title}, home">${inner}</a>`;
}

const MENU_ICON = raw('<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 6h12M3 12h12"/></svg>');
const CLOSE_ICON = raw('<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l10 10M14 4L4 14"/></svg>');

/** The feed and, when the owner shows them, the social profiles: the small links under menus. */
function extraLinks(context: PageContext): { label: string; url: string }[] {
  const social = context.site.appearance.showSocial ? [...context.site.social] : [];
  return [{ label: "Feed", url: "/feed.xml" }, ...social];
}

const extraList = (links: { label: string; url: string }[], className: string): SafeHtml =>
  html`<ul class="${className}">${links.map((link) => html`<li><a href="${link.url}"${link.url.startsWith("http") ? raw(' rel="me"') : ""}>${link.label}</a></li>`)}</ul>`;

/**
 * The phone menu. A <details> element opens and closes it without JavaScript; the open panel covers
 * the page while the site mark and the Close control stay on top of it.
 */
function phoneMenu(context: PageContext, header: readonly MenuLink[]): SafeHtml {
  return html`<details class="menu-phone">
<summary><span class="menu-open">${MENU_ICON}Menu</span><span class="menu-close">${CLOSE_ICON}Close</span></summary>
<nav class="menu-phone-panel" aria-label="Main">${menuList(header, { nested: true, className: "menu-phone-list" })}${extraList(extraLinks(context), "menu-phone-extra")}</nav>
</details>`;
}

function siteHeader(context: PageContext): SafeHtml {
  const header = context.site.menus.header;
  // With the header menu off, or empty, the footer menu is the site's navigation.
  const showMenu = context.site.appearance.menuPlacement !== "off" && header.length > 0;
  return html`<header class="site-header">
${siteMark(context)}
${showMenu ? html`<nav class="menu-desktop" aria-label="Main">${menuList(header, { nested: true })}</nav>${phoneMenu(context, header)}` : ""}
</header>`;
}

function footerLine(context: PageContext): SafeHtml {
  const { site } = context;
  const owner = site.appearance.footerText ||`© ${new Date().getUTCFullYear()} ${site.ownerName || site.title}`;
  return html`<p class="footer-line">${owner}${site.appearance.showCredit ? " · Built with Kaku" : ""}</p>`;
}

function siteFooter(context: PageContext): SafeHtml {
  const { site } = context;
  const footerIsMain = site.appearance.menuPlacement === "off" || site.menus.header.length === 0;
  return html`<footer class="site-footer">
<nav aria-label="${footerIsMain ? "Main" : "Footer"}">${menuList(site.menus.footer, { nested: false, className: "footer-menu" })}${extraList([...extraLinks(context), ...privacyLinks(site)], "footer-extra")}</nav>
${footerLine(context)}
</footer>`;
}

/** The whole body: skip link, header, the page's own main content and the footer. */
export function frame(context: PageContext, main: SafeHtml): SafeHtml {
  return html`<a class="skip-link" href="#main">Skip to content</a>
<div class="page">
<div class="frame">
${siteHeader(context)}
<main id="main">${main}</main>
</div>
${siteFooter(context)}
</div>`;
}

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

/**
 * Newer, numbered pages and Older, as the list mocks draw them. The shared paginationNav has no page
 * numbers, so Minimal builds the same addresses (base, base/page/2, ...) itself.
 */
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

/** Text with blank lines between paragraphs, as the owner types the intro. */
export const paragraphs = (text: string, className: string): SafeHtml =>
  html`${text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => html`<p class="${className}">${part}</p>`)}`;
