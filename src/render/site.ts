// Renders a whole site version from its build input: every page, list, tag archive and
// generated file, plus the theme's stylesheet and fonts as content-named files. The result maps each
// public path to its bytes; the Publisher stores each under its hash. The draft preview draws one
// entry page with the same code (renderEntryPreview).

import { GENERATED_PATHS } from "../config";
import { html } from "../lib/html";
import { isReservedPath, slugify } from "../lib/paths";
import { sha256Hex } from "../lib/crypto";
import { renderDocument, styleVariables, markCurrent, type HeadInfo } from "./document";
import { atomFeed, llmsFull, llmsIndex, robotsTxt, securityTxt, sitemapXml } from "./generated";
import type { BuildInput, MediaInfo, PublicationData } from "./input";
import { renderStoredBody } from "./body";
import { commentsData, contactFormData, CONTACT_PAGE_PATH } from "./comments";
import { hasOwnPage, parseFields } from "./entry-fields";
import { newsletterFormData } from "./newsletter";
import { policyEntry, policyFacts, PRIVACY_PATH } from "./privacy";
import { publishedVideos } from "./videos";
import { shareData } from "./share";
import { FORM_DRAFT_SCRIPT } from "../lib/form-draft-script";
import { RELATIVE_TIME_SCRIPT } from "../lib/relative-time";
import { VISITOR_SCRIPT } from "../lib/visitor-script";
import { SHARE_SCRIPT } from "../lib/share-script";
import { DEFAULT_SETTINGS } from "../db/settings";
import type { StoredComment } from "./input";
import { projectIconId } from "../content/entries";
import { socialLabel, socialUrl } from "./social";
import type { SocialNetwork } from "../db/settings";
import { themeFor } from "../../themes/index";
import type { CommentsData, ContactFormData, HomeBlockData, ListData, MediaRef, PageContext, PublishedEntry, RelatedEntries, SectionInfo, SiteData, TermRef, Theme } from "./types";

export interface RenderedFile {
  body: string | Uint8Array;
  contentType: string;
  /** Pages answer `no-cache`; theme files are content-named and can be kept for good. */
  immutable?: boolean;
  /** The page carries a comment or contact form and is served with the CSP that allows Turnstile. */
  forms?: boolean;
  /** The page carries the Cloudflare Web Analytics beacon and is served with the CSP that allows it. */
  analytics?: boolean;
  /** The page may load Google Analytics and is served with the CSP that allows it. */
  googleAnalytics?: boolean;
}

export interface RenderedSite {
  files: Map<string, RenderedFile>;
  notFound: RenderedFile;
  redirects: Map<string, { to: string; code: 301 | 302 }>;
}

const HTML_TYPE = "text/html; charset=utf-8";
const SCRIPT_TYPE = "text/javascript; charset=utf-8";
const FEED_ENTRIES = 20;
const ASSET_PREFIX = "/_kaku/site/";
const HASHED_NAME_CHARS = 20;

export const mediaRef = (media: MediaInfo | undefined): MediaRef | null =>
  media
    ? { url: media.url, alt: media.alt, width: media.width, height: media.height, mime: media.mime, srcset: media.variants.map((width) => `${media.url.replace(/\.[a-z0-9]+$/i, "")}-${width}.webp ${width}w`).join(", ") }
    : null;

const tagRef = (name: string): TermRef => ({ kind: "tag", name, slug: slugify(name, 60), path: `/tag/${slugify(name, 60)}` });

function toEntry(publication: PublicationData, input: BuildInput, byUrl: Map<string, MediaInfo>): PublishedEntry {
  const fields = parseFields(publication.fields_json);
  const { html: body, text, onlyPhotos, readingMinutes } = renderStoredBody(publication.body_json, (url) => mediaRef(byUrl.get(url)), input.settings.integrations?.support ?? null);
  // The Publish step stores the post's cover style as fields.cover and a page's width as fields.width.
  const coverStyle = fields.cover === "inline" || fields.cover === "none" ? fields.cover : "full";
  const pageWidth = fields.width === "wide" || fields.width === "full" ? fields.width : "standard";
  const coverCaption = typeof fields.coverCaption === "string" ? fields.coverCaption.trim() : "";
  return {
    id: publication.entryId,
    type: publication.type,
    path: publication.path,
    section: publication.section,
    title: publication.title || "Untitled",
    subtitle: publication.subtitle,
    html: body,
    text,
    onlyPhotos,
    excerpt: publication.excerpt,
    // A project without a cover shows its icon, so themes have one image field to draw.
    cover: mediaRef(input.media[publication.cover_media_id ?? (publication.type === "project" ? (projectIconId(publication.fields_json) ?? "") : "")]),
    coverStyle,
    coverCaption,
    pageWidth,
    seoTitle: publication.seo_title,
    seoDescription: publication.seo_description,
    previewTitle: publication.preview_title,
    previewDescription: publication.preview_description,
    fields,
    tags: publication.tags.map(tagRef),
    category: publication.category ? { kind: "category", name: publication.category, slug: slugify(publication.category, 60), path: null } : null,
    author: publication.author,
    publishedAt: publication.published_at,
    updatedAt: publication.updated_at,
    pinned: publication.pinned === 1,
    menuOrder: publication.menu_order,
    readingMinutes,
  };
}

function siteData(input: BuildInput): SiteData {
  const { general, reading, seo, appearance, privacy } = input.settings;
  return {
    title: general.title,
    tagline: general.tagline,
    language: general.language,
    origin: input.origin,
    ownerName: general.ownerName,
    intro: general.intro,
    icon: general.iconMediaId ? mediaRef(input.media[general.iconMediaId]) : null,
    social: Object.entries(general.social).flatMap(([network, handle]) => {
      const url = typeof handle === "string" && handle ? socialUrl(network as SocialNetwork, handle) : null;
      return url ? [{ network: network as SocialNetwork, label: socialLabel(network as SocialNetwork), url }] : [];
    }),
    menus: input.menus,
    appearance,
    reading: { postsPerPage: reading.postsPerPage, readingTime: reading.readingTime, feedContent: reading.feedContent, sections: reading.sections },
    seo: { noindex: seo.noindex, googleVerification: seo.googleVerification, bingVerification: seo.bingVerification },
    dateFormat: general.dateFormat,
    timeZone: general.timeZone,
    ...(input.settings.integrations?.support ? { support: input.settings.integrations.support } : {}),
    ...(input.settings.integrations?.webAnalyticsToken ? { webAnalyticsToken: input.settings.integrations.webAnalyticsToken } : {}),
    ...(input.settings.integrations?.googleAnalyticsId ? { googleAnalyticsId: input.settings.integrations.googleAnalyticsId } : {}),
    ...(privacy?.cookieNotice ? { cookieNotice: { text: privacy.cookieText } } : {}),
    ...(privacy?.policy ? { privacyPath: PRIVACY_PATH } : {}),
    // The form needs Turnstile like the other forms, so without a site key it is left out rather than drawn broken.
    ...(input.settings.integrations?.newsletter && input.turnstileSiteKey ? { newsletter: newsletterFormData(input.turnstileSiteKey) } : {}),
  };
}

/**
 * The draft preview shows unpublished text to one signed-in person under the admin's policy, so it
 * carries no form that posts, no analytics that would count the visit and no cookie notice.
 */
function withoutVisitorServices(context: PageContext): PageContext {
  const { webAnalyticsToken: _webAnalytics, googleAnalyticsId: _googleAnalytics, cookieNotice: _cookieNotice, newsletter: _newsletter, ...site } = context.site;
  return { ...context, site };
}

const DATE_OPTIONS: Record<SiteData["dateFormat"], Intl.DateTimeFormatOptions> = {
  "d MMMM yyyy": { day: "numeric", month: "long", year: "numeric" },
  "MMMM d, yyyy": { month: "long", day: "numeric", year: "numeric" },
  "yyyy-MM-dd": { year: "numeric", month: "2-digit", day: "2-digit" },
};

function dateFormatter(site: SiteData): (iso: string) => string {
  const locale = site.dateFormat === "MMMM d, yyyy" ? "en-US" : site.dateFormat === "yyyy-MM-dd" ? "en-CA" : "en-GB";
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat(locale, { ...DATE_OPTIONS[site.dateFormat], timeZone: site.timeZone });
  } catch {
    format = new Intl.DateTimeFormat(locale, { ...DATE_OPTIONS[site.dateFormat], timeZone: "UTC" });
  }
  return (iso) => format.format(new Date(iso));
}

const newestFirst = (a: PublishedEntry, b: PublishedEntry) => b.publishedAt.localeCompare(a.publishedAt);
const byMenuOrder = (a: PublishedEntry, b: PublishedEntry) => a.menuOrder - b.menuOrder || a.title.localeCompare(b.title);

function sectionEntries(section: SectionInfo, entries: PublishedEntry[]): PublishedEntry[] {
  if (section.type === "project") return entries.filter((entry) => entry.type === "project").sort(byMenuOrder);
  return entries.filter((entry) => entry.type === "post" && entry.section === section.path).sort(newestFirst);
}

/** The path of the list an entry belongs to: a post's own section, the projects list, or none for a page. */
const listPathOf = (entry: PublishedEntry, sections: readonly SectionInfo[]): string | null =>
  entry.type === "project" ? (sections.find((section) => section.type === "project")?.path ?? null) : entry.section;

/**
 * The section most of a tag's posts belong to. `tagged` runs newest first and the sort keeps that
 * order between equal counts, so on a tie the section with the newest post wins.
 */
function mainSectionOf(tagged: readonly PublishedEntry[]): string | null {
  const counts = new Map<string, number>();
  for (const { section } of tagged) if (section) counts.set(section, (counts.get(section) ?? 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0] ?? null;
}

/** Splits a list into pages at `/base`, `/base/page/2` and so on. */
function paginate(base: string, entries: PublishedEntry[], perPage: number): { path: string; list: ListData }[] {
  const pages = Math.max(1, Math.ceil(entries.length / perPage));
  const pathFor = (page: number) => (page === 1 ? base : `${base === "/" ? "" : base}/page/${page}`);
  return Array.from({ length: pages }, (_, index) => ({
    path: pathFor(index + 1),
    list: { total: entries.length, entries: entries.slice(index * perPage, (index + 1) * perPage), pagination: { page: index + 1, pages, previous: index > 0 ? pathFor(index) : null, next: index + 1 < pages ? pathFor(index + 2) : null } },
  }));
}

const LATEST_STRIP = 3;

function relatedTo(entry: PublishedEntry, entries: PublishedEntry[]): RelatedEntries {
  if (entry.type === "page") return { newer: null, older: null, latest: [] };
  const siblings = entry.type === "project" ? entries.filter((candidate) => candidate.type === "project").sort(byMenuOrder) : entries.filter((candidate) => candidate.type === "post" && candidate.section === entry.section).sort(newestFirst);
  const index = siblings.findIndex((candidate) => candidate.id === entry.id);
  return {
    newer: siblings[index - 1] ?? null,
    older: siblings[index + 1] ?? null,
    ...(entry.type === "project" ? { position: index + 1 } : {}),
    latest: entry.type === "post" ? siblings.filter((candidate) => candidate.id !== entry.id).slice(0, LATEST_STRIP) : [],
  };
}

function groupComments(comments: readonly StoredComment[]): Map<string, StoredComment[]> {
  const grouped = new Map<string, StoredComment[]>();
  for (const comment of comments) grouped.set(comment.entryId, [...(grouped.get(comment.entryId) ?? []), comment]);
  return grouped;
}

function homeBlocks(input: BuildInput, sections: SectionInfo[], entries: PublishedEntry[]): HomeBlockData[] {
  const blocks: HomeBlockData[] = [];
  for (const block of input.settings.reading.home) {
    if (block.kind === "intro") blocks.push({ kind: "intro", text: input.settings.general.intro });
    else if (block.kind === "page") {
      const entry = entries.find((candidate) => candidate.id === block.entryId);
      if (entry) blocks.push({ kind: "page", entry });
    } else {
      const section = sections.find((candidate) => candidate.path === block.section);
      if (!section) continue;
      const listed = sectionEntries(section, entries);
      const ordered = block.kind === "latest" ? [...listed.filter((entry) => entry.pinned), ...listed.filter((entry) => !entry.pinned)].slice(0, block.count) : listed;
      blocks.push(block.kind === "latest" ? { kind: "latest", section, entries: ordered } : { kind: "projects", section, entries: ordered });
    }
  }
  return blocks;
}

/**
 * The site-wide search and sharing defaults from SEO settings. A site version built from settings
 * saved before these fields existed has them missing, so each falls back to the older behaviour.
 */
interface HeadDefaults {
  searchTitle: string;
  description: string;
  shareImage: MediaRef | null;
}

function headDefaults(input: BuildInput): HeadDefaults {
  const seo = input.settings.seo;
  return {
    searchTitle: seo.searchTitle ?? "",
    description: seo.defaultDescription ?? "",
    shareImage: seo.shareImageMediaId ? mediaRef(input.media[seo.shareImageMediaId]) : null,
  };
}

function entryHead(site: SiteData, entry: PublishedEntry, defaults: HeadDefaults): HeadInfo {
  const description = entry.seoDescription || entry.previewDescription || entry.excerpt || defaults.description || site.tagline;
  const url = `${site.origin}${entry.path}`;
  const jsonLd =
    entry.type === "post"
      ? [{ "@context": "https://schema.org", "@type": "BlogPosting", headline: entry.title, description, url, datePublished: entry.publishedAt, dateModified: entry.updatedAt, author: { "@type": "Person", name: entry.author || site.ownerName }, ...(entry.cover ? { image: `${site.origin}${entry.cover.url}` } : {}) }]
      : [{ "@context": "https://schema.org", "@type": "WebPage", name: entry.title, description, url, dateModified: entry.updatedAt }];
  return {
    title: entry.seoTitle || entry.previewTitle || `${entry.title} · ${site.title}`,
    description,
    path: entry.path,
    image: entry.cover ?? defaults.shareImage,
    type: entry.type === "post" ? "article" : "website",
    jsonLd,
  };
}

function homeHead(site: SiteData, defaults: HeadDefaults): HeadInfo {
  const sameAs = site.social.map((link) => link.url);
  return {
    title: defaults.searchTitle || (site.tagline ? `${site.title} · ${site.tagline}` : site.title),
    description: defaults.description || site.tagline || site.intro.slice(0, 160),
    path: "/",
    image: defaults.shareImage ?? site.icon,
    jsonLd: [
      { "@context": "https://schema.org", "@type": "WebSite", name: site.title, url: `${site.origin}/` },
      ...(site.ownerName ? [{ "@context": "https://schema.org", "@type": "Person", name: site.ownerName, url: `${site.origin}/`, ...(sameAs.length ? { sameAs } : {}) }] : []),
    ],
  };
}

function listHead(site: SiteData, title: string, path: string, crumbs: { name: string; path: string }[], defaults: HeadDefaults, description = ""): HeadInfo {
  return {
    title: `${title} · ${site.title}`,
    description: description || `${title} on ${site.title}`,
    path,
    image: defaults.shareImage,
    jsonLd: [{ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: crumbs.map((crumb, index) => ({ "@type": "ListItem", position: index + 1, name: crumb.name, item: `${site.origin}${crumb.path}` })) }],
  };
}

async function hashedAsset(files: Map<string, RenderedFile>, name: string, body: string | Uint8Array, contentType: string): Promise<string> {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  const path = `${ASSET_PREFIX}${(await sha256Hex(bytes)).slice(0, HASHED_NAME_CHARS)}${extension}`;
  files.set(path, { body: bytes, contentType, immutable: true });
  return path;
}

/** The theme's stylesheet with each asset(name) pointing at its address, or at nothing when the asset is missing. */
const themeCss = (theme: Theme, assetUrls: ReadonlyMap<string, string>): string =>
  theme.css.replace(/asset\(([a-z0-9._/-]+)\)/gi, (_match, name: string) => (assetUrls.has(name) ? `url("${assetUrls.get(name)}")` : "local(none)"));

/** Copies the theme's files and stylesheet into the site version and returns the stylesheet links. */
async function themeFiles(theme: Theme, site: SiteData, files: Map<string, RenderedFile>, loadAsset: AssetLoader): Promise<{ stylesheets: string[]; assetUrls: Map<string, string> }> {
  const assetUrls = new Map<string, string>();
  for (const [name, asset] of Object.entries(theme.assets)) {
    const bytes = await loadAsset(asset.source);
    // A missing font leaves the CSS fallback stack in charge rather than failing the whole build.
    if (bytes) assetUrls.set(name, await hashedAsset(files, name, bytes, asset.contentType));
  }
  const css = themeCss(theme, assetUrls);
  return { stylesheets: [await hashedAsset(files, "theme.css", css, "text/css; charset=utf-8"), await hashedAsset(files, "style.css", styleVariables(site.appearance, theme.manifest.accentsOnDark), "text/css; charset=utf-8")], assetUrls };
}

/**
 * The draft preview's stylesheets, keyed by their address under `prefix`. They are the build's two
 * stylesheets with each theme asset pointing at the static copy Kaku already serves under /_kaku/,
 * so a preview has its styles and fonts before the first publish and right after a theme change,
 * when no site version holds the content-named copies yet. The name is the content hash, so a page
 * drawn under one theme never picks up a stylesheet rendered for another.
 */
export async function previewStylesheets(input: BuildInput, prefix: string): Promise<Map<string, string>> {
  const theme = themeFor(input.settings.appearance.theme);
  const assetUrls = new Map(Object.entries(theme.assets).map(([name, asset]) => [name, asset.source]));
  const sheets = new Map<string, string>();
  for (const css of [themeCss(theme, assetUrls), styleVariables(siteData(input).appearance, theme.manifest.accentsOnDark)]) {
    sheets.set(`${prefix}${(await sha256Hex(new TextEncoder().encode(css))).slice(0, HASHED_NAME_CHARS)}.css`, css);
  }
  return sheets;
}

/** Reads one of Kaku's static files; null when it is missing. */
export type AssetLoader = (source: string) => Promise<Uint8Array | null>;

/** What every page of one render shares: the site, its theme files and the entries as themes see them. */
interface RenderBase {
  files: Map<string, RenderedFile>;
  site: SiteData;
  theme: Theme;
  stylesheets: string[];
  entries: PublishedEntry[];
  sections: SectionInfo[];
  defaults: HeadDefaults;
  /** `sectionPath` is the list the page belongs to, whose menu link is marked with it. */
  contextFor: (path: string, sectionPath?: string | null) => PageContext;
}

/** Where a render's theme files come from: stored with the site version, or served for the preview. */
type ThemeSource = { kind: "build"; loadAsset: AssetLoader } | { kind: "preview"; prefix: string };

async function renderBase(input: BuildInput, source: ThemeSource): Promise<RenderBase> {
  const files = new Map<string, RenderedFile>();
  const site = siteData(input);
  const theme = themeFor(input.settings.appearance.theme);
  const { stylesheets, assetUrls } =
    source.kind === "build"
      ? await themeFiles(theme, site, files, source.loadAsset)
      : { stylesheets: [...(await previewStylesheets(input, source.prefix)).keys()], assetUrls: new Map(Object.entries(theme.assets).map(([name, asset]) => [name, asset.source])) };
  const byUrl = new Map(Object.values(input.media).map((media) => [media.url, media]));
  const formatDate = dateFormatter(site);
  return {
    files,
    site,
    theme,
    stylesheets,
    entries: input.entries.map((publication) => toEntry(publication, input, byUrl)),
    sections: input.settings.reading.sections.map(({ description, ...section }) => ({ ...section, sectionDescription: description ?? "" })),
    defaults: headDefaults(input),
    contextFor: (path, sectionPath = null) => ({ site: { ...site, menus: { header: markCurrent(site.menus.header, path, sectionPath), footer: markCurrent(site.menus.footer, path, sectionPath) } }, path, formatDate, asset: (name) => assetUrls.get(name) ?? "" }),
  };
}

type PageRender = (context: PageContext) => ReturnType<Theme["notFound"]>;

/**
 * One entry's page, as the site version and the draft preview both draw it. A preview shows the
 * entry's comments with the form closed and leaves the contact form out, so the page posts nothing.
 */
function entryView(input: BuildInput, base: RenderBase, entry: PublishedEntry, stored: readonly StoredComment[], preview: boolean): { head: HeadInfo; render: PageRender; forms: boolean; showsComments: boolean } {
  const commentSettings = input.settings.reading.comments ?? DEFAULT_SETTINGS.reading.comments;
  const { checks: formChecks, aiProvider } = input.settings.integrations ?? {};
  const found = commentsData(entry, stored, commentSettings, input.turnstileSiteKey ?? "", Date.parse(input.builtAt), formChecks?.comments, aiProvider);
  const comments = found && preview ? { ...found, open: false } : found;
  const contactForm = !preview && entry.path === CONTACT_PAGE_PATH && entry.type === "page" && input.settings.email?.contactForm ? contactFormData(input.turnstileSiteKey ?? "", input.settings.general.contactEmail, formChecks?.messages, aiProvider) : undefined;
  // Deferred: Night, Iki, Ma and Satori, still written in TypeScript, do not draw entry.coverCaption,
  // section.sectionDescription or related.share; they show nothing for them. Minimal draws all three.
  const share = shareData(input.settings.reading.sharing, entry, listPathOf(entry, base.sections), base.site.origin);
  const related = { ...relatedTo(entry, base.entries), ...(comments ? { comments } : {}), share };
  const head = entryHead(base.site, entry, base.defaults);
  return {
    head: preview ? { ...head, noindex: true } : head,
    render: (context) => base.theme.entry({ ...context, ...(contactForm ? { contactForm } : {}) }, entry, related),
    forms: Boolean(comments?.open || contactForm),
    showsComments: Boolean(comments?.count),
  };
}

/** The generated privacy policy, drawn by the theme's page template. */
function policyPage(input: BuildInput, base: RenderBase, hasContactPage: boolean): { head: HeadInfo; render: PageRender } {
  const contact = { pagePath: hasContactPage ? CONTACT_PAGE_PATH : null, email: input.settings.general.contactEmail };
  const { formatDate } = base.contextFor(PRIVACY_PATH);
  const settingsChangedAt = input.settings.privacy?.updatedAt ?? input.builtAt;
  // Publishing a page can add or remove the videos part without any setting changing.
  const updatedAt = input.videosChangedAt && input.videosChangedAt > settingsChangedAt ? input.videosChangedAt : settingsChangedAt;
  const entry = policyEntry(policyFacts(input.settings), contact, publishedVideos(input.entries), updatedAt, formatDate);
  return {
    head: entryHead(base.site, entry, base.defaults),
    render: (context) => base.theme.entry({ ...context, policyPage: true }, entry, relatedTo(entry, base.entries)),
  };
}

export async function renderSite(input: BuildInput, loadAsset: AssetLoader): Promise<RenderedSite> {
  const base = await renderBase(input, { kind: "build", loadAsset });
  const { files, site, theme, stylesheets, defaults, contextFor } = base;
  // renderDocument adds the beacon to every page when the token is set, so every page needs the policy that allows it.
  // Google Analytics likewise: any page may load it, after Accept or at once.
  const analyticsFlags = { ...(site.webAnalyticsToken ? { analytics: true } : {}), ...(site.googleAnalyticsId ? { googleAnalytics: true } : {}) };
  const visitorScript = site.googleAnalyticsId || site.cookieNotice ? await hashedAsset(files, "visitor.js", VISITOR_SCRIPT, SCRIPT_TYPE) : undefined;
  // Copy link and Share… need a script; a page whose theme drew them says so in its result.
  const shareScript = input.settings.reading.sharing?.enabled ? await hashedAsset(files, "share.js", SHARE_SCRIPT, SCRIPT_TYPE) : undefined;
  const page: PageWriter = (path, head, render, options = {}) => {
    const { forms = false, scripts = [], sectionPath = null } = options;
    const context = contextFor(path, sectionPath);
    const rendered = render(context);
    const pageScripts = rendered.shareScript && shareScript ? [...scripts, shareScript] : scripts;
    files.set(path, { body: renderDocument(context, head, rendered, { stylesheets, scripts: pageScripts, visitorScript }), contentType: HTML_TYPE, ...(forms ? { forms: true } : {}), ...analyticsFlags });
  };
  const standalone = await sitePages(input, base, page, false);

  const posts = base.entries.filter((entry) => entry.type === "post").sort(newestFirst);
  files.set("/feed.xml", { body: atomFeed(site, posts.slice(0, FEED_ENTRIES), input.builtAt), contentType: "application/atom+xml; charset=utf-8" });
  files.set("/sitemap.xml", { body: sitemapXml(site, [...files.keys()].filter((path) => files.get(path)?.contentType === HTML_TYPE), base.entries), contentType: "application/xml; charset=utf-8" });
  files.set("/robots.txt", { body: robotsTxt(site, input.settings.seo), contentType: "text/plain; charset=utf-8" });
  // Settings saved before the switch existed have no llmsTxt, and the files were published then.
  if (input.settings.seo.llmsTxt !== false) {
    files.set("/llms.txt", { body: llmsIndex(site, input.settings.seo.llmsSummary, standalone), contentType: "text/plain; charset=utf-8" });
    files.set("/llms-full.txt", { body: llmsFull(site, standalone), contentType: "text/plain; charset=utf-8" });
  }
  const security = securityTxt(site, input.settings.general.contactEmail, input.builtAt);
  if (security) files.set("/.well-known/security.txt", { body: security, contentType: "text/plain; charset=utf-8" });

  const notFoundContext = contextFor("/404");
  const notFound = { body: renderDocument(notFoundContext, { title: `Not found · ${site.title}`, description: site.tagline, path: "/404", noindex: true }, theme.notFound(notFoundContext), { stylesheets, visitorScript }), contentType: HTML_TYPE, ...analyticsFlags };

  return { files, notFound, redirects: resolveRedirects(input, standalone, files) };
}

/** Writes one page of a render: its address, head, the theme's drawing and what it carries. */
type PageWriter = (path: string, head: HeadInfo, render: PageRender, options?: { forms?: boolean; scripts?: string[]; sectionPath?: string | null }) => void;

/**
 * Every HTML page of the site, handed to `page`: home, each entry with a page of its own, section
 * and tag lists with their later pages, and the generated privacy policy. A preview draws entries
 * with their comment forms closed and adds no scripts. Returns the entries with a page of their own.
 */
async function sitePages(input: BuildInput, base: RenderBase, page: PageWriter, preview: boolean): Promise<PublishedEntry[]> {
  const { files, site, theme, entries, sections, defaults } = base;

  // A project whose "own page" switch is off appears only in collection lists: it gets no page of
  // its own, so no sitemap, llms or redirect entry points at its address either.
  const standalone = entries.filter(hasOwnPage);
  page("/", homeHead(site, defaults), (context) => theme.home(context, homeBlocks(input, sections, entries)), { forms: Boolean(site.newsletter) });
  const commentsByEntry = groupComments(input.comments ?? []);
  for (const entry of standalone) {
    const view = entryView(input, base, entry, commentsByEntry.get(entry.id) ?? [], preview);
    // Themes put the newsletter form at the end of every post.
    const scripts = preview ? [] : [
      ...(view.showsComments ? [await hashedAsset(files, "relative-time.js", RELATIVE_TIME_SCRIPT, SCRIPT_TYPE)] : []),
      ...(view.forms ? [await hashedAsset(files, "form-draft.js", FORM_DRAFT_SCRIPT, SCRIPT_TYPE)] : []),
    ];
    page(entry.path, view.head, view.render, { forms: view.forms || (Boolean(site.newsletter) && entry.type === "post"), scripts, sectionPath: listPathOf(entry, sections) });
  }
  for (const section of sections) {
    const perPage = input.settings.reading.sections.find((candidate) => candidate.path === section.path)?.perPage ?? site.reading.postsPerPage;
    for (const { path, list } of paginate(section.path, sectionEntries(section, entries), perPage)) {
      page(path, listHead(site, section.name, path, [{ name: site.title, path: "/" }, { name: section.name, path: section.path }], defaults, section.sectionDescription), (context) => theme.section(context, section, list));
    }
  }
  const tags = new Map<string, { term: TermRef; entries: PublishedEntry[] }>();
  for (const entry of entries.filter((candidate) => candidate.type === "post")) {
    for (const term of entry.tags) {
      const group = tags.get(term.slug) ?? { term, entries: [] };
      group.entries.push(entry);
      tags.set(term.slug, group);
    }
  }
  for (const { term, entries } of tags.values()) {
    const tagged = entries.sort(newestFirst);
    const sectionPath = mainSectionOf(tagged);
    for (const { path, list } of paginate(term.path ?? `/tag/${term.slug}`, tagged, site.reading.postsPerPage)) {
      page(path, listHead(site, `Tagged ${term.name}`, path, [{ name: site.title, path: "/" }, { name: term.name, path: term.path ?? path }], defaults), (context) => theme.tag(context, term, list), { sectionPath });
    }
  }

  // A page, post or section the owner already has at /privacy stays: generated text never replaces it.
  if (site.privacyPath && !files.has(site.privacyPath)) {
    const policy = policyPage(input, base, files.has(CONTACT_PAGE_PATH));
    page(site.privacyPath, policy.head, policy.render);
  }
  return standalone;
}

/**
 * The theme preview: the page at `path` (or the theme's not-found page) drawn from a build input,
 * through the same page code as renderSite, with the preview's stylesheets under `stylesheetPrefix`.
 * Only the page asked for is drawn; the others are only marked, so the privacy policy still knows
 * whether the site has a contact page. Like the draft preview it posts nothing and counts no visit.
 */
export async function renderPagePreview(input: BuildInput, path: string, stylesheetPrefix: string): Promise<{ body: string; found: boolean }> {
  const base = await renderBase(input, { kind: "preview", prefix: stylesheetPrefix });
  const draw = (pagePath: string, head: HeadInfo, render: PageRender, sectionPath: string | null = null) => {
    const context = withoutVisitorServices(base.contextFor(pagePath, sectionPath));
    // No structured data: the page is never indexed, and the sandboxed frame logs each data block as a blocked script.
    return renderDocument(context, { ...head, noindex: true, jsonLd: [] }, render(context), { stylesheets: base.stylesheets });
  };
  let body: string | null = null;
  await sitePages(input, base, (pagePath, head, render, options = {}) => {
    base.files.set(pagePath, { body: "", contentType: HTML_TYPE });
    if (pagePath === path) body = draw(pagePath, head, render, options.sectionPath ?? null);
  }, true);
  if (body !== null) return { body, found: true };
  return { body: draw("/404", { title: `Not found · ${base.site.title}`, description: base.site.tagline, path: "/404", noindex: true }, (context) => base.theme.notFound(context)), found: false };
}

/**
 * The draft preview: one entry's page drawn from a build input with `working` in place of that
 * entry's published copy, or added when it has none. It uses the same theme, settings and page code
 * as renderSite; its stylesheet links point under `stylesheetPrefix`, where previewStylesheets
 * answers them, so they never depend on what the live site version stored.
 */
export async function renderEntryPreview(input: BuildInput, working: PublicationData & { publicationId: string }, stylesheetPrefix: string): Promise<RenderedFile> {
  const substituted: BuildInput = { ...input, entries: [...input.entries.filter((publication) => publication.entryId !== working.entryId), working] };
  const base = await renderBase(substituted, { kind: "preview", prefix: stylesheetPrefix });
  const entry = base.entries.find((candidate) => candidate.id === working.entryId);
  if (!entry) throw new Error("The previewed entry is missing from its own build input.");
  const view = entryView(substituted, base, entry, (substituted.comments ?? []).filter((comment) => comment.entryId === entry.id), true);
  const context = withoutVisitorServices(base.contextFor(entry.path, listPathOf(entry, base.sections)));
  return { body: renderDocument(context, view.head, view.render(context), { stylesheets: base.stylesheets }), contentType: HTML_TYPE };
}

/**
 * Old addresses point at their entry's current address. A redirect is dropped when its entry is not
 * published, when it would point at itself, or when the old address is reserved or now a page.
 */
function resolveRedirects(input: BuildInput, entries: PublishedEntry[], files: Map<string, RenderedFile>): RenderedSite["redirects"] {
  const pathOf = new Map(entries.map((entry) => [entry.id, entry.path]));
  const redirects: RenderedSite["redirects"] = new Map();
  for (const { from, entryId } of input.redirects) {
    const to = pathOf.get(entryId);
    if (!to || to === from || files.has(from) || isReservedPath(from, input.adminPath) || (GENERATED_PATHS as readonly string[]).includes(from)) continue;
    redirects.set(from, { to, code: 301 });
  }
  return redirects;
}

/** A minimal page for a site with nothing published yet. */
export const EMPTY_SITE_PAGE = html`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Nothing here yet</title><p>Nothing is published here yet.</p></html>`.toString();

