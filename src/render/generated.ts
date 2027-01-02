// Generated files rebuilt with every site version: the Atom and RSS feeds, the sitemap, robots.txt, the two
// llms files and security.txt. See docs/design.md, "SEO and discovery".

import type { SettingsGroups } from "../db/settings";
import { escapeHtml } from "../lib/html";
import { entryLink } from "./entry-fields";
import type { PublishedEntry, SiteData } from "./types";

const xml = escapeHtml;
const SECURITY_TXT_VALID_DAYS = 365;
const DAY_MS = 86_400_000;

/** Crawlers of answer engines that cite their sources, and of AI training sets. */
export const ANSWER_ENGINE_BOTS = ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"] as const;
export const TRAINING_BOTS = ["GPTBot", "ClaudeBot", "Google-Extended", "CCBot"] as const;

/** One feed: its title, its own address and the page it stands for. */
export interface FeedInfo {
  title: string;
  /** The feed's own path, such as /feed.xml or /blog/feed.xml. */
  selfPath: string;
  /** The list it follows, such as / or /blog. */
  pagePath: string;
}

export const siteFeed = (site: SiteData, selfPath = "/feed.xml"): FeedInfo => ({ title: site.title, selfPath, pagePath: "/" });

/** Settings › Reading: "Summary uses the post’s excerpt, or its first paragraph when it has none". */
const feedSummary = (post: PublishedEntry): string => post.excerpt || post.text.split("\n\n")[0] || "";

const feedAuthor = (site: SiteData, post: PublishedEntry): string => post.authorProfile?.name || post.author || site.ownerName || site.title;

/** Where a feed item links: entryLink made absolute, as a project without its own page links elsewhere. */
const feedLink = (site: SiteData, post: PublishedEntry): string => {
  const link = entryLink(post);
  return link.startsWith("/") ? `${site.origin}${link}` : link;
};

export function atomFeed(site: SiteData, posts: PublishedEntry[], builtAt: string, feed: FeedInfo = siteFeed(site)): string {
  const parts = atomParts(site, posts[0]?.updatedAt ?? builtAt, feed);
  return parts.start + posts.map(parts.item).join("") + parts.end;
}

export function atomParts(site: SiteData, updated: string, feed: FeedInfo = siteFeed(site)) {
  const entry = (post: PublishedEntry) => {
    // The id stays the entry's own address, which no other entry has, wherever its link goes.
    const id = `${site.origin}${post.path}`;
    const content = site.reading.feedContent === "full" ? `<content type="html">${xml(post.html.toString())}</content>` : `<summary>${xml(feedSummary(post))}</summary>`;
    return `<entry><title>${xml(post.title)}</title><link href="${xml(feedLink(site, post))}"/><id>${xml(id)}</id><published>${post.publishedAt}</published><updated>${post.updatedAt}</updated><author><name>${xml(feedAuthor(site, post))}</name></author>${content}</entry>`;
  };
  const page = `${site.origin}${feed.pagePath === "/" ? "/" : feed.pagePath}`;
  return { start: `<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom"><title>${xml(feed.title)}</title>${site.tagline ? `<subtitle>${xml(site.tagline)}</subtitle>` : ""}<link href="${xml(page)}"/><link rel="self" href="${xml(site.origin + feed.selfPath)}"/><id>${xml(page)}</id><updated>${updated}</updated>`, item: entry, end: `</feed>\n` };
}

/** RSS 2.0, with the full text in content:encoded when Settings › Reading asks for it. */
export function rssFeed(site: SiteData, posts: PublishedEntry[], builtAt: string, feed: FeedInfo = siteFeed(site, "/rss.xml")): string {
  const parts = rssParts(site, posts[0]?.updatedAt ?? builtAt, feed);
  return parts.start + posts.map(parts.item).join("") + parts.end;
}

export function rssParts(site: SiteData, updated: string, feed: FeedInfo = siteFeed(site, "/rss.xml")) {
  const rfc822 = (iso: string) => new Date(iso).toUTCString();
  const item = (post: PublishedEntry) => {
    const url = `${site.origin}${post.path}`;
    const link = feedLink(site, post);
    const full = site.reading.feedContent === "full" ? `<content:encoded>${xml(post.html.toString())}</content:encoded>` : "";
    return `<item><title>${xml(post.title)}</title><link>${xml(link)}</link><guid isPermaLink="${link === url}">${xml(url)}</guid><pubDate>${rfc822(post.publishedAt)}</pubDate><dc:creator>${xml(feedAuthor(site, post))}</dc:creator><description>${xml(feedSummary(post))}</description>${full}</item>`;
  };
  return { start: `<?xml version="1.0" encoding="utf-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>${xml(feed.title)}</title><link>${xml(site.origin + feed.pagePath)}</link><description>${xml(site.tagline || site.title)}</description><language>${xml(site.language)}</language><lastBuildDate>${rfc822(updated)}</lastBuildDate><atom:link href="${xml(site.origin + feed.selfPath)}" rel="self" type="application/rss+xml"/>`, item: item, end: `</channel></rss>\n` };
}

export function sitemapXml(site: SiteData, htmlPaths: string[], entries: PublishedEntry[]): string {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const url = (path: string) => {
    const entry = byPath.get(path);
    const image = entry?.cover ? `<image:image><image:loc>${xml(site.origin + entry.cover.url)}</image:loc></image:image>` : "";
    return `<url><loc>${xml(site.origin + path)}</loc>${entry ? `<lastmod>${entry.updatedAt}</lastmod>` : ""}${image}</url>`;
  };
  return `<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">${htmlPaths.sort().map(url).join("")}</urlset>\n`;
}

/**
 * While the site is hidden from search, search engines may still fetch its pages: they have to read the noindex on
 * them, and an address they may not fetch can stay in their results. AI crawlers are refused, and no sitemap is named.
 */
export function robotsTxt(site: SiteData, seo: SettingsGroups["seo"]): string {
  const lines = ["User-agent: *", "Allow: /", ""];
  for (const bot of ANSWER_ENGINE_BOTS) lines.push(`User-agent: ${bot}`, seo.answerEngines && !seo.noindex ? "Allow: /" : "Disallow: /", "");
  for (const bot of TRAINING_BOTS) lines.push(`User-agent: ${bot}`, seo.trainingCrawlers && !seo.noindex ? "Allow: /" : "Disallow: /", "");
  if (!seo.noindex) lines.push(`Sitemap: ${site.origin}/sitemap.xml`, "");
  return lines.join("\n");
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** llms.txt: the site's name and summary, then every entry's title, address and excerpt as plain text. */
type IndexEntry = Pick<PublishedEntry, "title" | "path" | "excerpt" | "type">;
export function llmsIndex(site: SiteData, summary: string, entries: IndexEntry[]): string {
  const listing = (entry: IndexEntry) => [oneLine(entry.title), `${site.origin}${entry.path}`, ...(entry.excerpt ? [oneLine(entry.excerpt)] : []), ""];
  const group = (heading: string, type: PublishedEntry["type"]) => {
    const listed = entries.filter((entry) => entry.type === type);
    return listed.length ? [`${heading}:`, "", ...listed.flatMap(listing)] : [];
  };
  const opening = oneLine(summary || site.tagline);
  return [site.title, "", ...(opening ? [opening, ""] : []), ...group("Posts", "post"), ...group("Notes", "note"), ...group("Pages", "page"), ...group("Projects", "project")].join("\n");
}

const ENTRY_SEPARATOR = `\n\n${"=".repeat(60)}\n\n`;

/** The file's parts, one for each entry in it: together `before`, the parts with `between` among them, and `after`. */
export interface PiecedFile {
  before: string;
  between: string;
  after: string;
  pieces: { entry: PublishedEntry; draw: () => string }[];
}

export const wholeText = (file: PiecedFile): string => `${file.before}${file.pieces.map((piece) => piece.draw()).join(file.between)}${file.after}`;

export function fullTextItem(site: SiteData, entry: Pick<PublishedEntry, "title" | "path" | "author" | "updatedAt" | "excerpt" | "text">): string {
  return [entry.title, `${site.origin}${entry.path}`, `By ${entry.author || site.ownerName || site.title}, updated ${entry.updatedAt.slice(0, 10)}`, "", ...(entry.excerpt ? [entry.excerpt, ""] : []), entry.text].join("\n");
}

export function llmsFull(site: SiteData, entries: PublishedEntry[]): PiecedFile {
  const listed = entries.filter((entry) => entry.type !== "project");
  return { before: listed.length > 0 ? `${site.title}${ENTRY_SEPARATOR}` : site.title, between: ENTRY_SEPARATOR, after: "\n", pieces: listed.map((entry) => ({ entry, draw: () => fullTextItem(site, entry) })) };
}

/** security.txt needs a contact; without a contact email the file is left out. Its last day counts from the start of the month, so builds in one month write the same file. */
export function securityTxt(site: SiteData, contactEmail: string, builtAt: string): string | null {
  if (!contactEmail) return null;
  const expires = new Date(Date.parse(`${builtAt.slice(0, "2026-12".length)}-01`) + SECURITY_TXT_VALID_DAYS * DAY_MS).toISOString();
  return `Contact: mailto:${contactEmail}\nExpires: ${expires}\nPreferred-Languages: ${site.language}\nCanonical: ${site.origin}/.well-known/security.txt\n`;
}
