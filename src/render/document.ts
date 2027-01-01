// The shared core that every theme uses the same way: the document head (title, description,
// canonical, Open Graph, structured data, verification codes), menus, pagination and the small
// stylesheet generated from Style settings. A theme owns only the <body>.

import { html, jsonForScript, raw, safeUrl, type SafeHtml } from "../lib/html";
import { styleClasses } from "./style-variables";
import type { MenuLink, PageContext, Pagination, RenderedBody, ThemeManifest } from "./types";

export interface HeadInfo {
  title: string;
  description: string;
  /** The page's own path; the canonical URL is the site origin plus this. */
  path: string;
  image?: { url: string; width: number | null; height: number | null; alt: string } | null;
  type?: "website" | "article";
  jsonLd?: object[];
  noindex?: boolean;
  /** The page's own Atom feeds, named after the site's: a section's or a tag's list. */
  feeds?: { title: string; href: string }[];
}

export interface DocumentAssets {
  navigation?: SafeHtml[];
  /** The setting value of the theme that drew the page: lowercase letters, digits and hyphens. The page says it and so does the theme's stylesheet, so a page with another theme's styles can be told from a right one. */
  theme: string;
  /** Stylesheets in order: the theme's, then the one generated from Style settings. */
  stylesheets: string[];
  /** Kaku's own scripts and the theme's, each a file of the site version, so the strict script policy covers them. Loaded with defer. */
  scripts?: string[];
  /**
   * Scripts that must run before the first paint, loaded without defer: the image-frames script,
   * which hides a picture's alt text and the broken-image icon until the picture arrives.
   */
  headScripts?: string[];
  /** The script behind the cookie notice and Google Analytics, on sites with either (src/lib/visitor-script.ts). */
  visitorScript?: string;
}

const absolute = (origin: string, path: string): string => (path.startsWith("http") ? path : `${origin}${path}`);

function headTags(context: PageContext, head: HeadInfo): SafeHtml {
  const { site } = context;
  const canonical = absolute(site.origin, head.path);
  const image = head.image ? absolute(site.origin, head.image.url) : null;
  const robots = site.seo.noindex || head.noindex ? html`<meta name="robots" content="noindex">` : "";
  return html`<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${head.title}</title>
<meta name="description" content="${head.description}">
<link rel="canonical" href="${canonical}">
${robots}
<meta property="og:site_name" content="${site.title}">
<meta property="og:title" content="${head.title}">
<meta property="og:description" content="${head.description}">
<meta property="og:url" content="${canonical}">
<meta property="og:type" content="${head.type ?? "website"}">
${image ? html`<meta property="og:image" content="${image}">${head.image?.width ? html`<meta property="og:image:width" content="${head.image.width}"><meta property="og:image:height" content="${head.image.height ?? ""}">` : ""}<meta property="og:image:alt" content="${head.image?.alt ?? ""}">` : ""}
<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">
${site.seo.googleVerification ? html`<meta name="google-site-verification" content="${site.seo.googleVerification}">` : ""}
${site.seo.bingVerification ? html`<meta name="msvalidate.01" content="${site.seo.bingVerification}">` : ""}
<link rel="alternate" type="application/atom+xml" title="${site.title}" href="/feed.xml">
${(head.feeds ?? []).map((feed) => html`<link rel="alternate" type="application/atom+xml" title="${feed.title}" href="${feed.href}">`)}
${site.icon ? html`<link rel="icon" href="${site.icon.url}" type="${site.icon.mime}">
<link rel="apple-touch-icon" href="${site.icon.url}">` : html`<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">`}
${(head.jsonLd ?? []).map((data) => html`<script type="application/ld+json">${jsonForScript(data)}</script>`)}`;
}

const WEB_ANALYTICS_BEACON = "https://static.cloudflareinsights.com/beacon.min.js";

/**
 * Cloudflare Web Analytics' beacon, as Cloudflare's own snippet writes it. Only when the owner set a
 * site token; the page is then served with the policy that allows this script (src/http/headers.ts).
 * The token is letters and digits only (checked when it is saved and again when it is published).
 */
const analyticsBeacon = (token: string | undefined): SafeHtml | "" =>
  token ? html`<script defer src="${WEB_ANALYTICS_BEACON}" data-cf-beacon="${JSON.stringify({ token })}"></script>` : "";

/**
 * The cookie notice, first in the body so a keyboard or screen reader meets it before the page. It
 * starts hidden and the visitor script shows it to a browser that holds no answer, so a visitor who
 * has answered never sees it flash.
 */
function cookieNotice(site: PageContext["site"]): SafeHtml | "" {
  if (!site.cookieNotice) return "";
  return html`<section class="cookie-notice" aria-label="Cookies" tabindex="-1" data-cookie-notice hidden>
<p>${site.cookieNotice.text}${site.privacyPath ? html` <a href="${site.privacyPath}">Privacy policy</a>` : ""}</p>
<div class="cookie-actions"><button type="button" data-cookie-answer="declined">Decline</button><button type="button" data-cookie-answer="accepted">Accept</button></div>
</section>
`;
}

const visitorScriptTag = (site: PageContext["site"], src: string | undefined): SafeHtml | "" =>
  src ? html`<script src="${src}"${site.googleAnalyticsId ? html` data-analytics="${site.googleAnalyticsId}"` : ""} defer></script>` : "";

/** Wraps a theme's body in the full HTML document. */
export function renderDocument(context: PageContext, head: HeadInfo, rendered: RenderedBody, assets: DocumentAssets): string {
  const { appearance } = context.site;
  return html`<!doctype html>
<html lang="${context.site.language}" data-theme="${assets.theme}" data-mode="${appearance.mode}" data-text-size="${appearance.textSize}" data-menu="${appearance.menuPlacement}"${appearance.roundedImages ? raw(' data-rounded=""') : ""}>
<head>
${headTags(context, head)}
${assets.stylesheets.map((href) => html`<link rel="stylesheet" href="${href}">`)}${(assets.headScripts ?? []).map((src) => html`<script src="${src}"></script>`)}${(assets.scripts ?? []).map((src) => html`<script src="${src}" defer></script>`)}${visitorScriptTag(context.site, assets.visitorScript)}
</head>
<body class="${[rendered.bodyClass, ...styleClasses(appearance)].filter(Boolean).join(" ")}">
${cookieNotice(context.site)}${rendered.body}${analyticsBeacon(context.site.webAnalyticsToken)}
${assets.navigation}</body>
</html>
`.toString();
}

/** Only the link to the page itself claims to be the current page; a link to its section says "true". */
const currentAttribute = (link: MenuLink): SafeHtml => raw(link.current === "page" ? ' aria-current="page"' : link.current === "section" ? ' aria-current="true"' : "");

/** A menu as nested lists. Links that fail safeUrl are dropped rather than written. */
export function menuList(items: readonly MenuLink[], options: { nested: boolean; className?: string }): SafeHtml {
  const item = (link: MenuLink): SafeHtml | "" => {
    const url = safeUrl(link.url);
    if (!url) return "";
    const children = options.nested && link.children.length > 0 ? html`<ul>${link.children.map(item)}</ul>` : "";
    return html`<li${link.children.length && options.nested ? raw(' class="has-children"') : ""}><a href="${url}"${currentAttribute(link)}>${link.label}</a>${children}</li>`;
  };
  return html`<ul${options.className ? html` class="${options.className}"` : ""}>${items.map(item)}</ul>`;
}

/** How a theme words and orders its pager. */
export interface PagerOptions {
  previous: string;
  next: string;
  /** The words of the count; "Page 2 of 3" when left out. */
  count?: (page: number, pages: number) => string;
  /** "between" puts the count between the two links, "first" puts it before both. */
  countPlace?: "between" | "first";
}

/**
 * Previous and next links for a paged list, or nothing on a single page. With the count first, the
 * links share one wrapper, so a theme can set the count and the links at the two ends of the row or
 * together in its centre.
 */
export function paginationNav(pagination: Pagination, options: PagerOptions = { previous: "Newer", next: "Older" }): SafeHtml {
  const { page, pages, previous, next } = pagination;
  if (pages <= 1) return html``;
  const previousLink = previous ? html`<a rel="prev" href="${previous}">${options.previous}</a>` : "";
  const nextLink = next ? html`<a rel="next" href="${next}">${options.next}</a>` : "";
  const count = html`<span class="pagination-count">${options.count?.(page, pages) ?? `Page ${page} of ${pages}`}</span>`;
  if (options.countPlace === "first") return html`<nav class="pagination pagination-count-first" aria-label="Pages">${count}<span class="pagination-links">${previousLink}${nextLink}</span></nav>`;
  // An empty span holds the place of a missing link, so the count stays in the middle.
  const placeholder = html`<span></span>`;
  return html`<nav class="pagination" aria-label="Pages">
${previousLink || placeholder}
${count}
${nextLink || placeholder}
</nav>`;
}

/** An <img> for a media file, with its size and WebP copies so the browser picks the right one. */
export function picture(media: { url: string; alt: string; width: number | null; height: number | null; srcset: string }, sizes: string, options: { eager?: boolean; className?: string } = {}): SafeHtml {
  return html`<img src="${media.url}" alt="${media.alt}"${media.width && media.height ? html` width="${media.width}" height="${media.height}"` : ""}${media.srcset ? html` srcset="${media.srcset}" sizes="${sizes}"` : ""}${options.eager ? raw(' fetchpriority="high"') : raw(' loading="lazy"')} decoding="async"${options.className ? html` class="${options.className}"` : ""}>`;
}

/**
 * Marks the menu links that lead to the page at `path` or to a list it belongs to. Entries and tags
 * have flat addresses, so `sectionPath` names the list a post, project or tag sits in.
 */
export function markCurrent(items: readonly MenuLink[], path: string, sectionPath: string | null = null): MenuLink[] {
  const currentFor = (url: string): MenuLink["current"] => {
    if (url === path) return "page";
    return url !== "/" && (url === sectionPath || path.startsWith(`${url}/`)) ? "section" : undefined;
  };
  return items.map((link) => ({ ...link, current: currentFor(link.url), children: markCurrent(link.children, path, sectionPath) }));
}
