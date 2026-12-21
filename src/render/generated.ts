// Generated files rebuilt with every site version: the Atom feed, the sitemap, robots.txt, the two
// llms files and security.txt. See docs/design.md, "SEO and discovery".

import type { SettingsGroups } from "../db/settings";
import { escapeHtml } from "../lib/html";
import { markdownToText } from "./markdown";
import type { PublishedEntry, SiteData } from "./types";

const xml = escapeHtml;
const SECURITY_TXT_VALID_DAYS = 365;
const DAY_MS = 86_400_000;

/** Crawlers of answer engines that cite their sources, and of AI training sets. */
export const ANSWER_ENGINE_BOTS = ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"] as const;
export const TRAINING_BOTS = ["GPTBot", "ClaudeBot", "Google-Extended", "CCBot"] as const;

export function atomFeed(site: SiteData, posts: PublishedEntry[], builtAt: string): string {
  const updated = posts[0]?.updatedAt ?? builtAt;
  const entry = (post: PublishedEntry) => {
    const url = `${site.origin}${post.path}`;
    const content = site.reading.feedContent === "full" ? `<content type="html">${xml(post.html.toString())}</content>` : `<summary>${xml(post.excerpt)}</summary>`;
    return `<entry><title>${xml(post.title)}</title><link href="${xml(url)}"/><id>${xml(url)}</id><published>${post.publishedAt}</published><updated>${post.updatedAt}</updated><author><name>${xml(post.author || site.ownerName || site.title)}</name></author>${content}</entry>`;
  };
  return `<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom"><title>${xml(site.title)}</title>${site.tagline ? `<subtitle>${xml(site.tagline)}</subtitle>` : ""}<link href="${xml(site.origin)}/"/><link rel="self" href="${xml(site.origin)}/feed.xml"/><id>${xml(site.origin)}/</id><updated>${updated}</updated>${posts.map(entry).join("")}</feed>\n`;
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

export function robotsTxt(site: SiteData, seo: SettingsGroups["seo"]): string {
  if (seo.noindex) return "User-agent: *\nDisallow: /\n";
  const lines = ["User-agent: *", "Allow: /", ""];
  for (const bot of ANSWER_ENGINE_BOTS) lines.push(`User-agent: ${bot}`, seo.answerEngines ? "Allow: /" : "Disallow: /", "");
  for (const bot of TRAINING_BOTS) lines.push(`User-agent: ${bot}`, seo.trainingCrawlers ? "Allow: /" : "Disallow: /", "");
  lines.push(`Sitemap: ${site.origin}/sitemap.xml`, "");
  return lines.join("\n");
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function llmsIndex(site: SiteData, summary: string, entries: PublishedEntry[]): string {
  const link = (entry: PublishedEntry) => `- [${oneLine(entry.title)}](${site.origin}${entry.path}${site.seo.markdownCopies && entry.type !== "project" ? ".md" : ""})${entry.excerpt ? `: ${oneLine(entry.excerpt)}` : ""}`;
  const group = (heading: string, type: PublishedEntry["type"]) => {
    const listed = entries.filter((entry) => entry.type === type);
    return listed.length ? [`## ${heading}`, "", ...listed.map(link), ""] : [];
  };
  return [`# ${site.title}`, "", ...(summary ? [`> ${oneLine(summary)}`, ""] : site.tagline ? [`> ${oneLine(site.tagline)}`, ""] : []), ...group("Posts", "post"), ...group("Pages", "page"), ...group("Projects", "project")].join("\n");
}

export function llmsFull(site: SiteData, entries: PublishedEntry[]): string {
  const parts = entries
    .filter((entry) => entry.type !== "project")
    .map((entry) => [`# ${entry.title}`, "", `${site.origin}${entry.path}`, `By ${entry.author || site.ownerName || site.title}, updated ${entry.updatedAt.slice(0, 10)}`, "", ...(entry.excerpt ? [entry.excerpt, ""] : []), markdownToText(entry.markdown)].join("\n"));
  return [`# ${site.title}`, "", ...parts].join("\n\n---\n\n") + "\n";
}

/** security.txt needs a contact; without a contact email the file is left out. */
export function securityTxt(site: SiteData, contactEmail: string, builtAt: string): string | null {
  if (!contactEmail) return null;
  const expires = new Date(Date.parse(builtAt) + SECURITY_TXT_VALID_DAYS * DAY_MS).toISOString();
  return `Contact: mailto:${contactEmail}\nExpires: ${expires}\nPreferred-Languages: ${site.language}\nCanonical: ${site.origin}/.well-known/security.txt\n`;
}
