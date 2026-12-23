// Satori's page frame: skip link, header with the site name and header menu, the phone menu, and
// the footer. The phone menu is a <details> element because the public CSP allows no script.
// Labels are written as stored; the stylesheet sets them in lowercase.

import { html, raw, safeUrl, type SafeHtml } from "../../src/lib/html";
import { menuList } from "../../src/render/document";
import type { MenuLink, PageContext } from "../../src/render/types";
import { privacyLinks } from "../shared/privacy";

const CLOSE_ICON = raw('<svg class="icon-close" aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l10 10M14 4L4 14"/></svg>');

/** The header menu shows unless the owner turned it off or left it empty. */
export const headerMenuShown = (context: PageContext): boolean => context.site.appearance.menuPlacement !== "off" && context.site.menus.header.length > 0;

/** The site's own addresses in the footer menu that the header menu leaves out, such as a contact page. */
export function footerPages(context: PageContext): MenuLink[] {
  const { header, footer } = context.site.menus;
  return footer.filter((link) => link.url.startsWith("/") && !link.url.includes(".") && !header.some((other) => other.url === link.url));
}

/** "01." for the menu link to `path`, so a section or page carries its place in the menus: the header's links, then the footer's. */
export function menuNumber(context: PageContext, path: string): string {
  const index = [...context.site.menus.header, ...footerPages(context)].findIndex((link) => link.url === path);
  return index < 0 ? "" : `${String(index + 1).padStart(2, "0")}.`;
}

function phoneMenu(context: PageContext): SafeHtml {
  const { header, footer } = context.site.menus;
  return html`<details class="phone-menu">
<summary>${CLOSE_ICON}<span class="label-open">Menu</span><span class="label-close">Close</span></summary>
<div class="phone-panel">
<span class="phone-panel-label" aria-hidden="true">Menu</span>
<nav class="phone-nav" aria-label="Main">${menuList(header, { nested: true })}${footer.length ? menuList(footer, { nested: false, className: "phone-extra" }) : ""}</nav>
</div>
</details>`;
}

function siteHeader(context: PageContext): SafeHtml {
  const menu = headerMenuShown(context)
    ? html`<nav class="main-nav" aria-label="Main">${menuList(context.site.menus.header, { nested: true })}</nav>${phoneMenu(context)}`
    : "";
  return html`<header class="site-header"><div class="header-bar"><a class="brand" href="/"><span class="brand-mark" aria-hidden="true"></span>${context.site.title}</a>${menu}</div></header>`;
}

function footerNote(context: PageContext): SafeHtml {
  const { appearance, title } = context.site;
  // The year is the publish year: pages are rendered when the site version is built.
  const note = appearance.footerText || `© ${new Date().getUTCFullYear()} ${title}`;
  return html`<span class="footer-note">${note}${appearance.showCredit ? " · Built with Kaku" : ""}</span>`;
}

function siteFooter(context: PageContext): SafeHtml {
  const { menus, appearance, social } = context.site;
  // With the header menu off, the footer menu is the site's navigation landmark.
  const footerNav = menus.footer.length ? html`<nav aria-label="${headerMenuShown(context) ? "Footer" : "Main"}">${menuList(menus.footer, { nested: false })}</nav>` : "";
  const profiles = appearance.showSocial ? social : [];
  const socialList = profiles.length ? html`<ul class="social-links">${profiles.map((link) => html`<li><a href="${safeUrl(link.url) ?? "/"}" rel="me">${link.label}</a></li>`)}</ul>` : "";
  const policy = privacyLinks(context.site);
  const policyList = policy.length ? html`<ul>${policy.map((link) => html`<li><a href="${link.url}">${link.label}</a></li>`)}</ul>` : "";
  return html`<footer class="site-footer"><div class="footer-bar"><div class="footer-links">${footerNav}${socialList}${policyList}</div>${footerNote(context)}</div></footer>`;
}

/** Wraps a page's main content in the shared header and footer. */
export function frame(context: PageContext, content: SafeHtml, mainClass: string): SafeHtml {
  return html`<a class="skip-link" href="#main">Skip to content</a>
<div class="site">
${siteHeader(context)}
<main id="main" class="${mainClass}">${content}</main>
${siteFooter(context)}
</div>`;
}
