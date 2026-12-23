// The frame every Ma page shares (skip link, the header column with the site name and header menu, the
// phone menu behind a <details> button, and the footer list of links and credit) plus the small
// pieces several templates use.

import { html, raw, safeUrl, type SafeHtml } from "../../src/lib/html";
import { menuList, picture } from "../../src/render/document";
import type { MediaRef, MenuLink, PageContext, PublishedEntry, SectionInfo } from "../../src/render/types";
import { shortDate } from "../shared/dates";
import { privacyLinks } from "../shared/privacy";

/** The photo shapes the mocks use; each maps to an aspect-ratio class in style.ts. */
export type PhotoShape = "4x5" | "4x3" | "3x2" | "16x9";

const CREDIT_URL = "https://getkaku.org";

const CLOSE_ICON = raw('<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l10 10M14 4L4 14"/></svg>');

/** A link with its visible text: project links, social profiles and the feed. */
export interface LabelledLink {
  label: string;
  url: string;
}

/** An entry's own address; entry paths are site paths, so the fallback is only a guard. */
export const entryHref = (entry: PublishedEntry): string => safeUrl(entry.path) ?? "/";

export const timeTag = (context: PageContext, iso: string): SafeHtml => html`<time datetime="${iso}">${context.formatDate(iso)}</time>`;

/** The short date lists show, such as 18 Dec 2026. */
export const shortTimeTag = (context: PageContext, iso: string): SafeHtml => html`<time datetime="${iso}">${shortDate(context.site, iso)}</time>`;

/**
 * A cropped photo in one of the mock shapes. The `rise` class fades it in as it scrolls into view,
 * which style.ts applies only when the visitor allows motion and the browser has scroll timelines.
 */
export const photo = (media: MediaRef, shape: PhotoShape, sizes: string, eager = false): SafeHtml =>
  html`<div class="photo rise shape-${shape}">${picture(media, sizes, { eager })}</div>`;

/** A project's one-line description: stored as `line`, with `oneLine` read for older entries. */
export const projectLine = (entry: PublishedEntry): string => textField(entry, "line") || textField(entry, "oneLine");

/** A string field from a project's free-form fields, or empty. */
export function textField(entry: PublishedEntry, name: string): string {
  const value = entry.fields[name];
  return typeof value === "string" ? value.trim() : "";
}

/** A project's links, keeping only entries with a label and an address that passes safeUrl. */
export function projectLinks(entry: PublishedEntry): LabelledLink[] {
  const value = entry.fields.links;
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== "object") return [];
    const { label, url } = item as { label?: unknown; url?: unknown };
    const safe = typeof url === "string" ? safeUrl(url) : null;
    return typeof label === "string" && label.trim() && safe ? [{ label: label.trim(), url: safe }] : [];
  });
}

/** A post's excerpt or a project's one line, the short text under a title. */
export const summaryOf = (entry: PublishedEntry): string => (entry.type === "project" ? projectLine(entry) || entry.excerpt : entry.excerpt);

const STATUS_LABELS: Record<string, string> = { active: "Active", paused: "Paused", archived: "Archived" };

/** A project's status as people read it, or empty when it has none. */
export const statusLabel = (entry: PublishedEntry): string => STATUS_LABELS[textField(entry, "status")] ?? "";

/** The grey word beside a title: a project's group, a post's category or first tag. */
export function groupOf(entry: PublishedEntry): string {
  if (entry.type === "project") return textField(entry, "group");
  return entry.category?.name ?? entry.tags[0]?.name ?? "";
}

/** The section an entry is listed in: a post's own section, or the first projects section. */
export function sectionOf(context: PageContext, entry: PublishedEntry): Pick<SectionInfo, "path" | "name"> | null {
  const sections = context.site.reading.sections;
  return (entry.type === "project" ? sections.find((section) => section.type === "project") : sections.find((section) => section.path === entry.section)) ?? null;
}

/** The people-facing name for an entry's author, falling back to the site owner. */
export const authorName = (context: PageContext, entry: PublishedEntry): string => entry.author || context.site.ownerName;

/** "Updated <date>" when the entry changed on a later day than it was published, otherwise nothing. */
export function updatedNote(context: PageContext, entry: PublishedEntry): SafeHtml | "" {
  return entry.updatedAt.slice(0, 10) > entry.publishedAt.slice(0, 10) ? html`Updated ${timeTag(context, entry.updatedAt)}` : "";
}

/** Joins non-empty pieces with the mock's middle dot. */
export function joinDots(pieces: (SafeHtml | string)[]): SafeHtml {
  const kept = pieces.filter((piece) => piece !== "");
  return html`${kept.map((piece, index) => html`${index > 0 ? " · " : ""}${piece}`)}`;
}

export function tagList(entry: PublishedEntry): SafeHtml | "" {
  const tags = entry.tags.filter((term) => term.path && safeUrl(term.path));
  if (tags.length === 0) return "";
  return html`<ul class="tags" aria-label="Tags">${tags.map((term) => html`<li><a href="${safeUrl(term.path ?? "") ?? "/"}">${term.name}</a></li>`)}</ul>`;
}

const FEED_LINK: LabelledLink = { label: "Feed", url: "/feed.xml" };

/** The social profiles, when the owner shows them. The footer lists them before the feed, the phone menu after it. */
function socialLinks(context: PageContext): LabelledLink[] {
  // The core builds each profile address from the stored handle; safeUrl is a last guard.
  return context.site.appearance.showSocial ? context.site.social.flatMap((link) => (safeUrl(link.url) ? [{ label: link.label, url: link.url }] : [])) : [];
}

const extraItems = (links: LabelledLink[]): SafeHtml[] => links.map((link) => html`<li><a href="${link.url}"${link.url.startsWith("http") ? raw(' rel="me"') : ""}>${link.label}</a></li>`);

/**
 * The phone menu. A <details> element opens and closes it without JavaScript; the open panel covers
 * the page and the summary moves to its top right corner as the Close control.
 */
function phoneMenu(context: PageContext, header: readonly MenuLink[]): SafeHtml {
  return html`<details class="menu-phone">
<summary><span class="menu-open">Menu</span><span class="menu-close">${CLOSE_ICON}Close</span></summary>
<div class="menu-panel">
<p class="menu-panel-label" aria-hidden="true">Menu</p>
<nav aria-label="Main">${menuList(header, { nested: true, className: "menu-panel-list" })}</nav>
<ul class="menu-panel-extra">${extraItems([FEED_LINK, ...socialLinks(context)])}</ul>
</div>
</details>`;
}

function siteHeader(context: PageContext): SafeHtml {
  const header = context.site.menus.header;
  // With the header menu off, or empty, the footer menu is the site's navigation.
  const showMenu = context.site.appearance.menuPlacement !== "off" && header.length > 0;
  return html`<header class="site-header">
<a class="site-name" href="/">${context.site.title}</a>
${showMenu ? html`${phoneMenu(context, header)}<nav class="menu-wide" aria-label="Main">${menuList(header, { nested: true })}</nav>` : ""}
</header>`;
}

/**
 * The footer text the owner set, or a copyright line, then the credit when it is switched on. The
 * side column already opens with the site's name, so style.ts leaves it out of the copyright line there.
 */
function footerNote(context: PageContext): SafeHtml {
  const { appearance, title } = context.site;
  const text = appearance.footerText || html`© ${new Date().getUTCFullYear()}<span class="footer-owner"> ${title}</span>`;
  return joinDots([text, appearance.showCredit ? html`<a href="${CREDIT_URL}">Built with Kaku</a>` : ""]);
}

/** Ma's footer is one short list: the footer menu, the social links and feed, then the credit line. */
function siteFooter(context: PageContext): SafeHtml {
  const { menus, appearance } = context.site;
  // The footer menu is the navigation landmark when there is no header menu.
  const label = appearance.menuPlacement === "off" || menus.header.length === 0 ? "Main" : "Footer";
  return html`<footer class="site-footer">
${menus.footer.length > 0 ? html`<nav class="footer-menu" aria-label="${label}">${menuList(menus.footer, { nested: false })}</nav>` : ""}
<ul class="footer-extra">${extraItems([...socialLinks(context), FEED_LINK, ...privacyLinks(context.site)])}</ul>
<p class="footer-note">${footerNote(context)}</p>
</footer>`;
}

/** Wraps a page's main content in the shared header and footer. */
export function frame(context: PageContext, main: SafeHtml): SafeHtml {
  return html`<a class="skip-link" href="#main">Skip to content</a>
<div class="site">
${siteHeader(context)}
<main id="main" class="main">${main}</main>
${siteFooter(context)}
</div>`;
}
