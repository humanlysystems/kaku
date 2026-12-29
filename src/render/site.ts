// Renders a whole site version from its build input: every page, list, tag archive and
// generated file, plus the theme's stylesheet and fonts as content-named files. The result maps each
// public path to its bytes; the Publisher stores each under its hash. The draft preview draws one
// entry page with the same code (renderEntryPreview).

import { CONTENTS_MIN_HEADINGS, GENERATED_PATHS, NOTES_PATH, SEARCH_LIMITS } from "../config";
import { plainExcerpt } from "../lib/excerpt";
import { html, raw } from "../lib/html";
import { isReservedPath, slugify, tagPath } from "../lib/paths";
import { termSlug } from "../lib/term-slugs";
import { sha256Hex } from "../lib/crypto";
import { renderDocument, styleVariables, markCurrent, type FontFaceSource, type HeadInfo } from "./document";
import { atomFeed, type FeedInfo, llmsFull, llmsIndex, robotsTxt, rssFeed, securityTxt, siteFeed, sitemapXml } from "./generated";
import type { BuildInput, MediaInfo, PublicationData } from "./input";
import { renderGallery, renderStoredBody } from "./body";
import { GALLERY_LAYOUTS, isGalleryImages, readBody, type GalleryImage, type GalleryLayout } from "../content/body";
import { noteLabel } from "../content/note";
import { COPY_SCRIPT } from "../lib/copy-script";
import { commentsData, contactFormData, CONTACT_PAGE_PATH } from "./comments";
import { hasOwnPage, parseFields } from "./entry-fields";
import { layoutOf } from "../theme-format/data";
import { newsletterFormData } from "./newsletter";
import { policyEntry, policyFacts, PRIVACY_PATH } from "./privacy";
import { publishedVideos } from "./videos";
import { shareData } from "./share";
import { FORM_DRAFT_SCRIPT } from "../lib/form-draft-script";
import { RELATIVE_TIME_SCRIPT } from "../lib/relative-time";
import { VISITOR_SCRIPT } from "../lib/visitor-script";
import { SHARE_SCRIPT } from "../lib/share-script";
import { CONTENTS_SCRIPT } from "../lib/contents-script";
import { IMAGE_FRAMES_SCRIPT } from "../lib/image-frames-script";
import { DEFAULT_SETTINGS, type HomeBlock, homeShowsOf } from "../db/settings";
import type { StoredComment } from "./input";
import { projectIconId } from "../content/entries";
import { socialLabel, socialUrl } from "./social";
import type { SocialNetwork } from "../db/settings";
import { themeFor } from "../../themes/index";
import { loadUploadedTheme } from "../theme-upload/load";
import { DEFAULT_FEED_ITEMS } from "../config";
import { authorPath, type SocialHandles, type StoredProfile, websiteUrl } from "../content/profiles";
import { fontSource } from "../fonts/fonts";
import { buildSearchIndex } from "../search/index";
import { LIVE_SEARCH_SCRIPT } from "../search/script";
import { SEARCH_INDEX_PATH, SEARCH_MARKER, SEARCH_PATH, siteSearchData } from "./search";
import type { AuthorProfile, CommentsData, ContactFormData, HomeBlockData, NotesHomeBlockData, ListData, MediaRef, MenuLink, PageContext, PublishedEntry, RelatedEntries, SearchShellData, SectionInfo, SiteData, SocialLink, TermRef, Theme } from "./types";
import { ownValue } from "../lib/own";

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
const ASSET_PREFIX = "/_kaku/site/";
const HASHED_NAME_CHARS = 20;

export const mediaRef = (media: MediaInfo | undefined): MediaRef | null =>
  media
    ? { url: media.url, alt: media.alt, width: media.width, height: media.height, mime: media.mime, srcset: media.variants.map((width) => `${media.url.replace(/\.[a-z0-9]+$/i, "")}-${width}.webp ${width}w`).join(", ") }
    : null;

const FEED_FILE = "feed.xml";
const ATOM_TYPE = "application/atom+xml; charset=utf-8";
const RSS_TYPE = "application/rss+xml; charset=utf-8";
/** The site's RSS feed, and the addresses WordPress and Ghost use for their feeds, which point at it. */
const RSS_PATH = "/rss.xml";
const OLD_FEED_PATHS = ["/feed", "/rss"] as const;

/** A list's own Atom feed: /blog/feed.xml for /blog. */
const feedPathOf = (listPath: string): string => `${listPath}/${FEED_FILE}`;

/** The kinds of entry that carry tags and list on a tag's page; pages have none. */
const isTagged = (type: PublicationData["type"]): boolean => type === "post" || type === "note" || type === "project";

/** The slug of each tag, as the save that stored the tag chose it. */
function tagSlugger(input: BuildInput): (name: string) => string {
  const holders = new Map(Object.entries(input.heldTagSlugs ?? {}));
  return (name) => termSlug("tag", name, holders);
}

/** How many published posts, notes and projects carry each tag, by slug, with the name the first of them used. */
function tagCounts(input: BuildInput): Map<string, { name: string; count: number }> {
  const counts = new Map<string, { name: string; count: number }>();
  const slugOf = tagSlugger(input);
  for (const publication of input.entries) {
    if (!isTagged(publication.type)) continue;
    for (const name of new Set(publication.tags)) {
      const slug = slugOf(name);
      counts.set(slug, { name: counts.get(slug)?.name ?? name, count: (counts.get(slug)?.count ?? 0) + 1 });
    }
  }
  return counts;
}

const tagRef = (name: string, slug: string, counts: ReadonlyMap<string, { count: number }>): TermRef => {
  return { kind: "tag", name, slug, path: tagPath(slug), count: counts.get(slug)?.count ?? 0, feedPath: feedPathOf(tagPath(slug)) };
};

/** Social links from stored handles, each address built from the network's fixed table; empty or broken handles are left out. */
const socialLinks = (handles: SocialHandles): SocialLink[] =>
  Object.entries(handles).flatMap(([network, handle]) => {
    const url = typeof handle === "string" && handle ? socialUrl(network as SocialNetwork, handle) : null;
    return url ? [{ network: network as SocialNetwork, label: socialLabel(network as SocialNetwork), url }] : [];
  });

const authorProfile = (profile: StoredProfile, input: BuildInput): AuthorProfile => ({
  name: profile.name,
  slug: profile.slug,
  path: authorPath(profile.slug),
  photo: profile.photoMediaId ? mediaRef(ownValue(input.media, profile.photoMediaId)) : null,
  bio: profile.bio,
  website: websiteUrl(profile.website),
  social: socialLinks(profile.social),
  showBox: profile.showBox,
});

/**
 * A post's Format from its Publish step (fields.format). Only posts have one; a post saved before
 * Format existed is Standard, so publishing this code changes no page that is already up.
 */
const formatOf = (publication: PublicationData, fields: Record<string, unknown>): PublishedEntry["format"] => (publication.type === "post" && fields.format === "photo" ? "photo" : "standard");

/** A project's photos (fields.gallery), drawn as a gallery; empty when it has none or they fail the gallery rules. */
function projectGallery(fields: Record<string, unknown>, lookup: (url: string) => MediaRef | null): PublishedEntry["gallery"] {
  const gallery = fields.gallery as { layout?: unknown; images?: unknown } | undefined;
  if (!gallery || typeof gallery !== "object") return raw("");
  const layout: GalleryLayout = GALLERY_LAYOUTS.includes(gallery.layout as GalleryLayout) ? (gallery.layout as GalleryLayout) : "grid";
  try {
    isGalleryImages(gallery.images);
  } catch {
    // A gallery that does not pass is left off the page; the server refuses one on save, so only a hand-edited row gets here.
    return raw("");
  }
  return renderGallery(layout, gallery.images as GalleryImage[], lookup);
}

/** A project's first gallery photo, for photo layouts; null when it has no gallery that passes. */
function projectGalleryCover(fields: Record<string, unknown>, lookup: (url: string) => MediaRef | null): MediaRef | null {
  const images = (fields.gallery as { images?: unknown } | undefined)?.images;
  try {
    isGalleryImages(images);
  } catch {
    // Left out as projectGallery leaves the gallery out: the server refuses one like it on save.
    return null;
  }
  return lookup((images as GalleryImage[])[0]!.src);
}

/**
 * A list's entries as its layout draws them: in a photo layout of projects each shows its photo
 * cover rather than its icon. Other lists keep `cover` as it is.
 */
function withLayoutCovers(theme: Theme, section: SectionInfo, listed: PublishedEntry[]): PublishedEntry[] {
  if (section.type !== "project" || layoutOf(theme.manifest, section)?.kind !== "photo") return listed;
  return listed.map((entry) => ({ ...entry, cover: entry.photoCover }));
}

function toEntry(publication: PublicationData, input: BuildInput, byUrl: Map<string, MediaInfo>, counts: ReadonlyMap<string, { count: number }>, slugOf: (name: string) => string): PublishedEntry {
  const fields = parseFields(publication.fields_json);
  const lookup = (url: string) => mediaRef(byUrl.get(url));
  const isNote = publication.type === "note";
  const { html: body, text, onlyPhotos, readingMinutes, contents, firstPhoto, photoCount } = renderStoredBody(publication.body_json, lookup, input.settings.integrations?.support ?? null, { copyButtons: isNote });
  const format = formatOf(publication, fields);
  const ownCover = mediaRef(ownValue(input.media, publication.cover_media_id ?? (publication.type === "project" ? (projectIconId(publication.fields_json) ?? "") : "")));
  const explicitCover = mediaRef(ownValue(input.media, publication.cover_media_id ?? ""));
  const galleryCover = publication.type === "project" ? projectGalleryCover(fields, lookup) : null;
  // The Publish step stores the post's cover style as fields.cover and a page's width as fields.width.
  // A photo post hides its cover on its own page; lists show the cover, else its first photo.
  const coverStyle = format === "photo" ? "none" : fields.cover === "inline" || fields.cover === "none" ? fields.cover : "full";
  const pageWidth = fields.width === "wide" || fields.width === "full" ? fields.width : "standard";
  const coverCaption = typeof fields.coverCaption === "string" ? fields.coverCaption.trim() : "";
  const stored = publication.author_id ? input.authors?.[publication.author_id] : undefined;
  const profile = stored ? authorProfile(stored, input) : undefined;
  return {
    id: publication.entryId,
    type: publication.type,
    path: publication.path,
    section: publication.section,
    // A note has no title; its opening words stand in for one in feeds, search, link previews and the page's <title>.
    title: isNote ? noteLabel(readBody(publication.body_json)) || "Note" : publication.title || "Untitled",
    subtitle: publication.subtitle,
    html: body,
    text,
    onlyPhotos,
    format,
    firstPhoto,
    photoCount,
    gallery: publication.type === "project" ? projectGallery(fields, lookup) : raw(""),
    excerpt: publication.excerpt,
    // A project without a cover shows its icon, so themes have one image field to draw.
    cover: ownCover ?? (format === "photo" ? firstPhoto : null),
    photoCover: publication.type === "project" ? (explicitCover ?? galleryCover ?? ownCover) : (ownCover ?? (format === "photo" ? firstPhoto : null)),
    coverStyle,
    coverCaption,
    pageWidth,
    seoTitle: publication.seo_title,
    seoDescription: publication.seo_description,
    previewTitle: publication.preview_title,
    previewDescription: publication.preview_description,
    fields,
    tags: publication.tags.map((name) => tagRef(name, slugOf(name), counts)),
    category: publication.category ? { kind: "category", name: publication.category, slug: slugify(publication.category, 60), path: null } : null,
    // The name as it is now; publications keep the name from when they were published, for older site versions.
    author: profile?.name || publication.author,
    ...(profile ? { authorProfile: profile } : {}),
    publishedAt: publication.published_at,
    updatedAt: publication.updated_at,
    pinned: publication.pinned === 1,
    menuOrder: publication.menu_order,
    readingMinutes,
    // The Publish step's switch is fields.contents; left unset, a post with enough headings shows the list.
    contents: publication.type === "post" && fields.contents !== false && contents.length >= CONTENTS_MIN_HEADINGS ? contents : [],
  };
}

function siteData(input: BuildInput): SiteData {
  const { general, reading, seo, appearance, privacy } = input.settings;
  const counts = tagCounts(input);
  return {
    title: general.title,
    tagline: general.tagline,
    language: general.language,
    origin: input.origin,
    ownerName: general.ownerName,
    intro: general.intro,
    icon: general.iconMediaId ? mediaRef(ownValue(input.media, general.iconMediaId)) : null,
    social: socialLinks(general.social),
    menus: input.menus,
    appearance,
    reading: { postsPerPage: reading.postsPerPage, readingTime: reading.readingTime, feedContent: reading.feedContent, feedItems: reading.feedItems ?? DEFAULT_FEED_ITEMS, sections: reading.sections },
    tags: [...counts].sort(([, a], [, b]) => b.count - a.count || a.name.localeCompare(b.name)).map(([slug, { name }]) => tagRef(name, slug, counts)),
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
    // Settings published before search existed have no reading.search; those sites get the default, on.
    ...(siteSearchData(reading.search ?? DEFAULT_SETTINGS.reading.search) ? { search: siteSearchData(reading.search ?? DEFAULT_SETTINGS.reading.search)! } : {}),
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

/** Pinned posts first, then the rest; each part keeps its order, so both stay newest first. */
const pinnedFirst = (entries: PublishedEntry[]): PublishedEntry[] => [...entries.filter((entry) => entry.pinned), ...entries.filter((entry) => !entry.pinned)];

/** Published notes, pinned ones first, then newest first: the order of the notes list and the home page's Notes block. */
const notesOf = (entries: readonly PublishedEntry[]): PublishedEntry[] => pinnedFirst(entries.filter((entry) => entry.type === "note").sort(newestFirst));

/** The notes list as a section, for themes that draw it with their section list and for its feed. */
const notesSection = (total: number): SectionInfo => ({ ...EMPTY_SECTION, path: NOTES_PATH, name: "Notes", showCovers: false, total, feedPath: feedPathOf(NOTES_PATH) });

function sectionEntries(section: Pick<SectionInfo, "path" | "type">, entries: PublishedEntry[]): PublishedEntry[] {
  if (section.type === "project") return entries.filter((entry) => entry.type === "project").sort(byMenuOrder);
  return pinnedFirst(entries.filter((entry) => entry.type === "post" && entry.section === section.path).sort(newestFirst));
}

/** Paused and archived projects stay on the projects list and leave the home page. One without a status is active, as the project form shows it. */
const isActiveProject = (entry: PublishedEntry): boolean => !OFF_HOME_STATUSES.has(entry.fields.status);
const OFF_HOME_STATUSES: ReadonlySet<unknown> = new Set(["paused", "archived"]);

/** The path of the list an entry belongs to: a post's own section, the projects list, the notes list, or none for a page. */
const listPathOf = (entry: PublishedEntry, sections: readonly SectionInfo[]): string | null =>
  entry.type === "project" ? (sections.find((section) => section.type === "project")?.path ?? null) : entry.type === "note" ? NOTES_PATH : entry.section;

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
  const siblings =
    entry.type === "project"
      ? entries.filter((candidate) => candidate.type === "project").sort(byMenuOrder)
      : entry.type === "note"
        ? entries.filter((candidate) => candidate.type === "note").sort(newestFirst)
        : entries.filter((candidate) => candidate.type === "post" && candidate.section === entry.section).sort(newestFirst);
  const index = siblings.findIndex((candidate) => candidate.id === entry.id);
  // A project without a page of its own has no address to link to, so the links pass over it.
  return {
    newer: siblings.slice(0, Math.max(index, 0)).reverse().find(hasOwnPage) ?? null,
    older: siblings.slice(index + 1).find(hasOwnPage) ?? null,
    ...(entry.type === "project" ? { position: index + 1 } : {}),
    latest: entry.type === "post" ? siblings.filter((candidate) => candidate.id !== entry.id).slice(0, LATEST_STRIP) : [],
  };
}

function groupComments(comments: readonly StoredComment[]): Map<string, StoredComment[]> {
  const grouped = new Map<string, StoredComment[]>();
  for (const comment of comments) grouped.set(comment.entryId, [...(grouped.get(comment.entryId) ?? []), comment]);
  return grouped;
}

/**
 * The home page's blocks. A Notes block reaches a theme that draws notes as it is; a theme without a
 * notes drawing gets it as a list of latest entries, which every theme draws.
 */
function homeBlocks(input: BuildInput, theme: Theme, sections: SectionInfo[], entries: PublishedEntry[], chosen: readonly HomeBlock[]): NotesHomeBlockData[] {
  const blocks: NotesHomeBlockData[] = [];
  for (const block of chosen) {
    if (block.kind === "intro") blocks.push({ kind: "intro", text: input.settings.general.intro });
    else if (block.kind === "notes") {
      // Like a block with no section to show, a Notes block with no published notes is left out.
      const notes = notesOf(entries).slice(0, block.count);
      if (notes.length > 0) blocks.push({ kind: "notes", entries: notes, path: NOTES_PATH });
    }
    else if (block.kind === "page") {
      const entry = entries.find((candidate) => candidate.id === block.entryId);
      if (entry) blocks.push({ kind: "page", entry });
    } else {
      const section = sections.find((candidate) => candidate.path === block.section);
      if (!section) continue;
      const chosenEntries = sectionEntries(section, entries);
      const listed = withLayoutCovers(theme, section, block.kind === "projects" ? chosenEntries.filter(isActiveProject) : chosenEntries);
      // sectionEntries already puts a post section's pinned posts first.
      const ordered = block.kind === "latest" ? listed.slice(0, block.count) : listed;
      // With no published post, or every project paused or archived, there is nothing to list, so the heading goes too.
      if (ordered.length > 0) blocks.push({ kind: block.kind, section, entries: ordered });
    }
  }
  return blocks;
}

/** The home page, with each Notes block as a list of latest entries for a theme that has no drawing for notes. */
function drawHome(theme: Theme, context: PageContext, blocks: NotesHomeBlockData[], notesTotal: number): ReturnType<Theme["home"]> {
  if (theme.notes) return theme.notes.home(context, blocks);
  return theme.home(context, blocks.map((block): HomeBlockData => (block.kind === "notes" ? { kind: "latest", section: notesSection(notesTotal), entries: block.entries } : block)));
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
    shareImage: seo.shareImageMediaId ? mediaRef(ownValue(input.media, seo.shareImageMediaId)) : null,
  };
}

function entryHead(site: SiteData, entry: PublishedEntry, defaults: HeadDefaults): HeadInfo {
  // A note has no excerpt, so its own words describe it, cut as the search results cut a missing excerpt.
  const noteText = entry.type === "note" ? plainExcerpt(entry.text, SEARCH_LIMITS.excerptChars) : "";
  const description = entry.seoDescription || entry.previewDescription || entry.excerpt || noteText || defaults.description || site.tagline;
  const url = `${site.origin}${entry.path}`;
  const jsonLd =
    entry.type === "post" || entry.type === "note"
      ? [{ "@context": "https://schema.org", "@type": "BlogPosting", headline: entry.title, description, url, datePublished: entry.publishedAt, dateModified: entry.updatedAt, author: { "@type": "Person", name: entry.author || site.ownerName, ...(entry.authorProfile ? { url: `${site.origin}${entry.authorProfile.path}` } : {}) }, ...(entry.cover ? { image: `${site.origin}${entry.cover.url}` } : {}) }]
      : [{ "@context": "https://schema.org", "@type": "WebPage", name: entry.title, description, url, dateModified: entry.updatedAt }];
  return {
    title: entry.seoTitle || entry.previewTitle || `${entry.title} · ${site.title}`,
    description,
    path: entry.path,
    image: entry.cover ?? defaults.shareImage,
    type: entry.type === "post" || entry.type === "note" ? "article" : "website",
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

function listHead(site: SiteData, title: string, path: string, crumbs: { name: string; path: string }[], defaults: HeadDefaults, description = "", feeds: HeadInfo["feeds"] = []): HeadInfo {
  return {
    title: `${title} · ${site.title}`,
    description: description || `${title} on ${site.title}`,
    path,
    image: defaults.shareImage,
    feeds,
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

/** The uploaded font files the heading and body fonts use, each with the address it is copied from. */
function uploadedFaces(input: BuildInput): FontFaceSource[] {
  const { headingFont, bodyFont } = input.settings.appearance;
  return (input.fonts ?? []).filter((font) => font.family === headingFont || font.family === bodyFont).flatMap((font) => font.styles.map((style) => ({ family: font.family, style, url: fontSource(font.id, style) })));
}

/** Copies the theme's files, the uploaded fonts in use and the stylesheets into the site version and returns the stylesheet links. */
async function themeFiles(theme: Theme, input: BuildInput, site: SiteData, files: Map<string, RenderedFile>, loadAsset: AssetLoader): Promise<{ stylesheets: string[]; assetUrls: Map<string, string> }> {
  const assetUrls = new Map<string, string>();
  for (const [name, asset] of Object.entries(theme.assets)) {
    const bytes = await loadAsset(asset.source);
    // A missing font leaves the CSS fallback stack in charge rather than failing the whole build.
    if (bytes) assetUrls.set(name, await hashedAsset(files, name, bytes, asset.contentType));
  }
  // Uploaded fonts are copied too, so a site version keeps its fonts after one is removed.
  const faces: FontFaceSource[] = [];
  for (const face of uploadedFaces(input)) {
    const bytes = await loadAsset(face.url);
    if (bytes) faces.push({ ...face, url: await hashedAsset(files, `${face.style}.woff2`, bytes, "font/woff2") });
  }
  const css = themeCss(theme, assetUrls);
  return { stylesheets: [await hashedAsset(files, "theme.css", css, "text/css; charset=utf-8"), await hashedAsset(files, "style.css", styleVariables(site.appearance, theme.manifest.accentsOnDark, faces), "text/css; charset=utf-8")], assetUrls };
}

/**
 * The draft preview's stylesheets, keyed by their address under `prefix`. They are the build's two
 * stylesheets with each theme asset pointing at the static copy Kaku already serves under /_kaku/,
 * so a preview has its styles and fonts before the first publish and right after a theme change,
 * when no site version holds the content-named copies yet. The name is the content hash, so a page
 * drawn under one theme never picks up a stylesheet rendered for another.
 */
export async function previewStylesheets(input: BuildInput, prefix: string, loadAsset: AssetLoader = noAssets): Promise<Map<string, string>> {
  const theme = await themeOf(input, loadAsset);
  const assetUrls = new Map(Object.entries(theme.assets).map(([name, asset]) => [name, asset.source]));
  const sheets = new Map<string, string>();
  // The preview links uploaded fonts where Kaku serves them, as it links the theme's fonts.
  for (const css of [themeCss(theme, assetUrls), styleVariables(siteData(input).appearance, theme.manifest.accentsOnDark, uploadedFaces(input))]) {
    sheets.set(`${prefix}${(await sha256Hex(new TextEncoder().encode(css))).slice(0, HASHED_NAME_CHARS)}.css`, css);
  }
  return sheets;
}

/** Reads one of Kaku's static files; null when it is missing. */
export type AssetLoader = (source: string) => Promise<Uint8Array | null>;

/** A loader with no files, for renders that never meet an uploaded theme, such as tests of bundled themes. */
const noAssets: AssetLoader = async () => null;

/**
 * The theme a render draws with: an uploaded theme's version, read through `loadAsset` from the
 * site's own bucket, or a bundled theme. An uploaded version whose files are gone falls back the way
 * an unknown name does in themeFor.
 */
async function themeOf(input: BuildInput, loadAsset: AssetLoader): Promise<Theme> {
  const name = input.settings.appearance.theme;
  return (await loadUploadedTheme(name, loadAsset, input.uploadedThemeScripts ?? [])) ?? themeFor(name);
}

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
type ThemeSource = { kind: "build"; loadAsset: AssetLoader } | { kind: "preview"; prefix: string; loadAsset: AssetLoader };

/** The data every template receives: the site, its published entries and its sections with their totals. */
export function renderData(input: BuildInput): Pick<RenderBase, "site" | "entries" | "sections"> {
  const site = siteData(input);
  const byUrl = new Map(Object.values(input.media).map((media) => [media.url, media]));
  const counts = tagCounts(input);
  const slugOf = tagSlugger(input);
  const entries = input.entries.map((publication) => toEntry(publication, input, byUrl, counts, slugOf));
  const sections = input.settings.reading.sections.map(({ description, ...section }) => ({ ...section, sectionDescription: description ?? "", total: sectionEntries(section, entries).length, feedPath: feedPathOf(section.path) }));
  return { site, entries, sections };
}

/**
 * A menu keeps the address an entry had when it was added. Its link follows the entry to a new address, as the
 * redirect from the old one does, so it is marked as current there. An address that is a page today stays as it is.
 */
function followMovedEntries(menu: MenuLink[], input: BuildInput, entries: PublishedEntry[]): MenuLink[] {
  const pathOf = new Map(entries.map((entry) => [entry.id, entry.path]));
  const taken = new Set(pathOf.values());
  const movedTo = new Map(input.redirects.filter(({ from }) => !taken.has(from)).map(({ from, entryId }) => [from, pathOf.get(entryId)]));
  const follow = (link: MenuLink): MenuLink => ({ ...link, url: movedTo.get(link.url) ?? link.url, children: link.children.map(follow) });
  return menu.map(follow);
}

async function renderBase(input: BuildInput, source: ThemeSource): Promise<RenderBase> {
  const files = new Map<string, RenderedFile>();
  const { site: stored, entries, sections } = renderData(input);
  const site: SiteData = { ...stored, menus: { header: followMovedEntries(stored.menus.header, input, entries), footer: followMovedEntries(stored.menus.footer, input, entries) } };
  const theme = await themeOf(input, source.loadAsset);
  const { stylesheets, assetUrls } =
    source.kind === "build"
      ? await themeFiles(theme, input, site, files, source.loadAsset)
      : { stylesheets: [...(await previewStylesheets(input, source.prefix, source.loadAsset)).keys()], assetUrls: new Map(Object.entries(theme.assets).map(([name, asset]) => [name, asset.source])) };
  const formatDate = dateFormatter(site);
  return {
    files,
    site,
    theme,
    stylesheets,
    entries,
    sections,
    defaults: headDefaults(input),
    contextFor: (path, sectionPath = null) => ({ site: { ...site, menus: { header: markCurrent(site.menus.header, path, sectionPath), footer: markCurrent(site.menus.footer, path, sectionPath) } }, path, formatDate, asset: (name) => assetUrls.get(name) ?? "" }),
  };
}

type PageRender = (context: PageContext) => ReturnType<Theme["notFound"]>;

/**
 * One entry's page, as the site version and the draft preview both draw it. A preview shows the
 * entry's comments with the form closed and leaves the contact form out, so the page posts nothing.
 */
interface EntryView {
  head: HeadInfo;
  render: PageRender;
  forms: boolean;
  showsComments: boolean;
}

function entryView(input: BuildInput, base: RenderBase, entry: PublishedEntry, stored: readonly StoredComment[], preview: boolean): EntryView {
  const commentSettings = input.settings.reading.comments ?? DEFAULT_SETTINGS.reading.comments;
  const { checks: formChecks, aiProvider } = input.settings.integrations ?? {};
  const found = commentsData(entry, stored, commentSettings, input.turnstileSiteKey ?? "", Date.parse(input.builtAt), formChecks?.comments, aiProvider);
  const comments = found && preview ? { ...found, open: false } : found;
  const contactForm = !preview && entry.path === CONTACT_PAGE_PATH && entry.type === "page" && input.settings.email?.contactForm ? contactFormData(input.turnstileSiteKey ?? "", input.settings.general.contactEmail, formChecks?.messages, aiProvider) : undefined;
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

/** The newest posts of the first posts section, which the search page offers when a query finds nothing. */
function recentForSearch(base: RenderBase): SearchShellData["recent"] {
  const section = base.sections.find((candidate) => candidate.type === "post");
  const entries = section ? [...sectionEntries(section, base.entries)].sort(newestFirst).slice(0, SEARCH_LIMITS.recentOnEmpty) : [];
  return section && entries.length > 0 ? { section, entries } : null;
}

/**
 * The search page as the site version stores it, with SEARCH_MARKER where the Worker writes the form
 * and results for each query (src/publisher/search.ts). A template theme draws it with search.html, or
 * list.html when it has none; a theme still in TypeScript without a search page uses its page drawing
 * with the marker as the page's text.
 */
function searchShell(base: RenderBase, builtAt: string): { head: HeadInfo; render: PageRender } {
  // Results pages are not indexed, as in WordPress and Ghost: they repeat what the entries say.
  const head: HeadInfo = { title: `Search · ${base.site.title}`, description: `Search ${base.site.title}`, path: SEARCH_PATH, noindex: true };
  const { search } = base.theme;
  if (search) return { head, render: (context) => search(context, { results: raw(SEARCH_MARKER), recent: recentForSearch(base) }) };
  const now = builtAt;
  const entry: PublishedEntry = {
    id: "search", type: "page", path: SEARCH_PATH, section: null, title: "Search", subtitle: "", html: raw(SEARCH_MARKER), text: "", onlyPhotos: false, format: "standard", firstPhoto: null, photoCount: 0, gallery: raw(""), excerpt: "", cover: null, photoCover: null, coverStyle: "none", coverCaption: "", pageWidth: "standard",
    seoTitle: "", seoDescription: "", previewTitle: "", previewDescription: "", fields: {}, tags: [], category: null, author: "", publishedAt: now, updatedAt: now, pinned: false, menuOrder: 0, readingMinutes: 1, contents: [],
  };
  return { head, render: (context) => base.theme.entry(context, entry, { newer: null, older: null, latest: [] }) };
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
  // The live search script loads only on pages whose theme drew the search box; without it the box's
  // button is a plain link to the results page.
  const searchScript = site.search ? await hashedAsset(files, "search.js", LIVE_SEARCH_SCRIPT, SCRIPT_TYPE) : undefined;
  // Pages that ask not to be indexed, such as /search, stay out of the sitemap.
  const unindexed = new Set<string>();
  const pageAssets = await kakuPageAssets(files);
  // loadUploadedTheme already leaves out the scripts of an uploaded theme whose owner has not turned
  // them on, so whatever scripts the theme still carries here are allowed to load.
  const themeScripts = themeScriptNames(theme, true).flatMap((name) => contextFor("/").asset(name) || []);
  const scriptsFor = (rendered: ReturnType<PageRender>, scripts: readonly string[] = []) => ({
    scripts: [...scripts, ...(rendered.shareScript && shareScript ? [shareScript] : []), ...(rendered.searchScript && searchScript ? [searchScript] : []), ...(rendered.contentsScript ? [pageAssets.contents] : []), ...themeScripts],
    headScripts: rendered.imageFrames ? [pageAssets.imageFrames] : [],
  });
  // A note's code snippet has a Copy button; only pages that show one load the script that works it.
  const copyScript = base.entries.some((entry) => entry.type === "note" && entry.html.toString().includes("data-copy")) ? await hashedAsset(files, "copy.js", COPY_SCRIPT, SCRIPT_TYPE) : undefined;
  const page: PageWriter = (path, head, render, options = {}) => {
    if (head.noindex) unindexed.add(path);
    const { forms = false, scripts = [], sectionPath = null } = options;
    const context = contextFor(path, sectionPath);
    const rendered = render(context);
    const showsCopy = copyScript && rendered.body.toString().includes("data-copy") ? [copyScript] : [];
    const pageScripts = scriptsFor(rendered, [...scripts, ...showsCopy]);
    files.set(path, { body: renderDocument(context, head, rendered, { stylesheets, ...pageScripts, visitorScript }), contentType: HTML_TYPE, ...(forms ? { forms: true } : {}), ...analyticsFlags });
  };
  const standalone = await sitePages(input, base, page, false);
  if (site.search) {
    const index = buildSearchIndex(standalone, base.sections, input.settings.reading.search ?? DEFAULT_SETTINGS.reading.search, contextFor(SEARCH_PATH).formatDate);
    files.set(SEARCH_INDEX_PATH, { body: JSON.stringify(index), contentType: "application/json; charset=utf-8" });
  }

  feedFiles(base, input.builtAt);
  files.set("/sitemap.xml", { body: sitemapXml(site, [...files.keys()].filter((path) => files.get(path)?.contentType === HTML_TYPE && !unindexed.has(path)), base.entries), contentType: "application/xml; charset=utf-8" });
  files.set("/robots.txt", { body: robotsTxt(site, input.settings.seo), contentType: "text/plain; charset=utf-8" });
  // Settings saved before the switch existed have no llmsTxt, and the files were published then.
  if (input.settings.seo.llmsTxt !== false) {
    files.set("/llms.txt", { body: llmsIndex(site, input.settings.seo.llmsSummary, standalone), contentType: "text/plain; charset=utf-8" });
    files.set("/llms-full.txt", { body: llmsFull(site, standalone), contentType: "text/plain; charset=utf-8" });
  }
  const security = securityTxt(site, input.settings.general.contactEmail, input.builtAt);
  if (security) files.set("/.well-known/security.txt", { body: security, contentType: "text/plain; charset=utf-8" });

  const notFoundContext = contextFor("/404");
  const notFoundBody = theme.notFound(notFoundContext);
  const notFound = { body: renderDocument(notFoundContext, { title: `Not found · ${site.title}`, description: site.tagline, path: "/404", noindex: true }, notFoundBody, { stylesheets, ...scriptsFor(notFoundBody), visitorScript }), contentType: HTML_TYPE, ...analyticsFlags };

  return { files, notFound, redirects: resolveRedirects(input, standalone, files) };
}

/**
 * The theme scripts a page loads, by their name in the theme's assets. A bundled theme's always load;
 * an uploaded theme's load only while the owner has turned them on (docs/design.md, "Scripts"), which
 * `uploadedScriptsOn` says.
 */
export const themeScriptNames = (theme: Pick<Theme, "scripts" | "uploaded">, uploadedScriptsOn: boolean): string[] => (theme.uploaded && !uploadedScriptsOn ? [] : (theme.scripts ?? []));

/**
 * Kaku's own scripts that only some pages load: the contents script, and the image-frames script that
 * runs in <head> on pages with loading frames. Each is a file of the site version, as share.js is.
 */
async function kakuPageAssets(files: Map<string, RenderedFile>): Promise<{ contents: string; imageFrames: string }> {
  return { contents: await hashedAsset(files, "contents.js", CONTENTS_SCRIPT, SCRIPT_TYPE), imageFrames: await hashedAsset(files, "image-frames.js", IMAGE_FRAMES_SCRIPT, SCRIPT_TYPE) };
}

/**
 * The site's Atom and RSS feeds, and an Atom feed for each section and each tag, every one newest
 * first with as many items as Settings › Reading asks for.
 */
function feedFiles(base: RenderBase, builtAt: string): void {
  const { files, site, entries, sections } = base;
  const newest = (listed: PublishedEntry[]) => [...listed].sort(newestFirst).slice(0, site.reading.feedItems ?? DEFAULT_FEED_ITEMS);
  // The site's feeds carry posts and notes together, as the notes list's own feed carries notes.
  const posts = newest(entries.filter((entry) => entry.type === "post" || entry.type === "note"));
  const atom = (path: string, listed: PublishedEntry[], feed: FeedInfo) => files.set(path, { body: atomFeed(site, newest(listed), builtAt, feed), contentType: ATOM_TYPE });
  files.set("/feed.xml", { body: atomFeed(site, posts, builtAt), contentType: ATOM_TYPE });
  files.set(RSS_PATH, { body: rssFeed(site, posts, builtAt), contentType: RSS_TYPE });
  for (const section of sections) atom(section.feedPath, sectionEntries(section, entries), { title: `${section.name} · ${site.title}`, selfPath: section.feedPath, pagePath: section.path });
  const notes = entries.filter((entry) => entry.type === "note");
  if (notes.length > 0 && files.has(NOTES_PATH) && !files.has(feedPathOf(NOTES_PATH))) atom(feedPathOf(NOTES_PATH), notes, { title: `Notes · ${site.title}`, selfPath: feedPathOf(NOTES_PATH), pagePath: NOTES_PATH });
  for (const { term, entries: tagged } of tagGroups(entries)) {
    const feedPath = term.feedPath ?? feedPathOf(term.path ?? tagPath(term.slug));
    atom(feedPath, tagged, { title: `Tagged ${term.name} · ${site.title}`, selfPath: feedPath, pagePath: term.path ?? tagPath(term.slug) });
  }
}

/**
 * The posts, notes and projects under each tag, keyed by the tag's slug. Projects without a page of
 * their own are in too, as the tag's count includes them; their rows link where entryLink says.
 */
function tagGroups(entries: readonly PublishedEntry[]): { term: TermRef; entries: PublishedEntry[] }[] {
  const tags = new Map<string, { term: TermRef; entries: PublishedEntry[] }>();
  for (const entry of entries.filter((candidate) => isTagged(candidate.type))) {
    for (const term of entry.tags) {
      const group = tags.get(term.slug) ?? { term, entries: [] };
      group.entries.push(entry);
      tags.set(term.slug, group);
    }
  }
  return [...tags.values()];
}

/** The posts of each author, keyed by author page address. Only posts list on an author page, as in WordPress. */
function authorGroups(entries: readonly PublishedEntry[]): { author: AuthorProfile; entries: PublishedEntry[] }[] {
  const authors = new Map<string, { author: AuthorProfile; entries: PublishedEntry[] }>();
  for (const entry of entries) {
    if (entry.type !== "post" || !entry.authorProfile) continue;
    const group = authors.get(entry.authorProfile.path) ?? { author: entry.authorProfile, entries: [] };
    group.entries.push(entry);
    authors.set(entry.authorProfile.path, group);
  }
  return [...authors.values()];
}

/**
 * Draws an author page with the theme's own author template, or else its section list titled with the
 * author's name and bio, in the layout of the section most of their posts are in (docs/design.md:
 * a missing author template falls back to the list).
 */
function drawAuthorPage(base: RenderBase, author: AuthorProfile, mainSection: string | null, list: ListData): PageRender {
  const { theme, sections } = base;
  if (theme.author) return (context) => theme.author!(context, author, list);
  const like = sections.find((section) => section.path === mainSection) ?? sections.find((section) => section.type === "post") ?? sections[0];
  const asSection: SectionInfo = { ...(like ?? EMPTY_SECTION), path: author.path, name: author.name, sectionDescription: author.bio, type: "post", total: list.total, feedPath: feedPathOf(author.path) };
  return (context) => theme.section(context, asSection, list);
}

const EMPTY_SECTION: SectionInfo = { path: "/", name: "", sectionDescription: "", type: "post", layout: "", layoutOptions: {}, showCovers: true, showExcerpts: true, showDates: true, total: 0, feedPath: "" };

/** The published page chosen as a static home page, or null when the home page shows something else or the page is gone. */
function staticHomeEntry(input: BuildInput, entries: readonly PublishedEntry[]): PublishedEntry | null {
  const shows = homeShowsOf(input.settings.reading);
  return shows.kind === "page" ? (entries.find((entry) => entry.id === shows.entryId && entry.type === "page") ?? null) : null;
}

/**
 * A static home page draws its page as the page's own address does, comments and contact form
 * included, as in WordPress. The page's search title, description and cover lead the head, and the
 * site's own home head fills what the page leaves empty; the canonical address is the home page.
 */
function staticHomeHead(base: RenderBase, entry: PublishedEntry, view: HeadInfo): HeadInfo {
  const home = homeHead(base.site, base.defaults);
  return {
    ...home,
    title: entry.seoTitle || entry.previewTitle || home.title,
    description: entry.seoDescription || entry.previewDescription || entry.excerpt || home.description,
    image: entry.cover ?? home.image,
    ...(view.noindex ? { noindex: true } : {}),
  };
}

/**
 * The home page, as Settings › Reading chooses. Your latest posts draws the section's first list page
 * at /, whose later pages are the section's own (/blog/page/2). A static page draws that page, and
 * your own mix draws the blocks. A latest-posts section deleted since falls back to the blocks.
 */
function homePage(input: BuildInput, base: RenderBase, page: PageWriter, staticHome: { entry: PublishedEntry; view: EntryView; scripts: string[] } | null): void {
  const { site, theme, entries, sections, defaults } = base;
  const shows = homeShowsOf(input.settings.reading);
  const head = homeHead(site, defaults);
  const latest = shows.kind === "latest" ? sections.find((section) => section.path === shows.section && section.type === "post") : undefined;
  if (latest) {
    const perPage = input.settings.reading.sections.find((candidate) => candidate.path === latest.path)?.perPage ?? site.reading.postsPerPage;
    const [first] = paginate(latest.path, withLayoutCovers(theme, latest, sectionEntries(latest, entries)), perPage);
    const list: ListData = { ...first!.list, pinnedFirst: true };
    page("/", head, (context) => theme.section(context, latest, list), { forms: Boolean(site.newsletter), sectionPath: latest.path });
    return;
  }
  if (staticHome) {
    const { entry, view, scripts } = staticHome;
    page("/", staticHomeHead(base, entry, view.head), view.render, { forms: view.forms, scripts, sectionPath: null });
    return;
  }
  // A static page that is no longer published falls back to the blocks rather than an empty home.
  page("/", head, (context) => drawHome(theme, context, homeBlocks(input, theme, sections, entries, input.settings.reading.home), notesOf(entries).length), { forms: Boolean(site.newsletter) });
}

/** Writes one page of a render: its address, head, the theme's drawing and what it carries. */
type PageWriter = (path: string, head: HeadInfo, render: PageRender, options?: { forms?: boolean; scripts?: string[]; sectionPath?: string | null }) => void;

/**
 * The notes list at /notes and its later pages, pinned notes first. Notes are used only when the owner
 * writes them, like posts and projects: with none published there is no /notes page. The address checks
 * keep entries, sections and redirects off /notes, but a section or page saved there before keeps it.
 */
function notesPages(input: BuildInput, base: RenderBase, page: PageWriter): void {
  const { files, site, theme, entries, defaults } = base;
  const notes = notesOf(entries);
  if (files.has(NOTES_PATH) || notes.length === 0) return;
  const section = notesSection(notes.length);
  // The notes feed is written only when there are notes (feedFiles), so an empty list links none.
  const feeds = notes.length > 0 ? [{ title: `Notes · ${site.title}`, href: section.feedPath }] : [];
  for (const { path, list } of paginate(NOTES_PATH, notes, site.reading.postsPerPage)) {
    const head = listHead(site, section.name, path, [{ name: site.title, path: "/" }, { name: section.name, path: NOTES_PATH }], defaults, "", feeds);
    const ordered: ListData = { ...list, pinnedFirst: true };
    page(path, head, (context) => (theme.notes ? theme.notes.list(context, ordered) : theme.section(context, section, ordered)), { sectionPath: NOTES_PATH });
  }
}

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
  const commentsByEntry = groupComments(input.comments ?? []);
  const viewScripts = async (view: EntryView): Promise<string[]> => (preview ? [] : [
    ...(view.showsComments ? [await hashedAsset(files, "relative-time.js", RELATIVE_TIME_SCRIPT, SCRIPT_TYPE)] : []),
    ...(view.forms ? [await hashedAsset(files, "form-draft.js", FORM_DRAFT_SCRIPT, SCRIPT_TYPE)] : []),
  ]);
  const homeEntry = staticHomeEntry(input, entries);
  const homeView = homeEntry ? entryView(input, base, homeEntry, commentsByEntry.get(homeEntry.id) ?? [], preview) : null;
  homePage(input, base, page, homeEntry && homeView ? { entry: homeEntry, view: homeView, scripts: await viewScripts(homeView) } : null);
  for (const entry of standalone) {
    const view = entryView(input, base, entry, commentsByEntry.get(entry.id) ?? [], preview);
    // The page chosen as the home page keeps its own address, with the home page as its canonical one.
    const head = entry.id === homeEntry?.id ? { ...view.head, path: "/" } : view.head;
    // Themes put the newsletter form at the end of every post.
    page(entry.path, head, view.render, { forms: view.forms || (Boolean(site.newsletter) && entry.type === "post"), scripts: await viewScripts(view), sectionPath: listPathOf(entry, sections) });
  }
  for (const section of sections) {
    const perPage = input.settings.reading.sections.find((candidate) => candidate.path === section.path)?.perPage ?? site.reading.postsPerPage;
    for (const { path, list } of paginate(section.path, withLayoutCovers(theme, section, sectionEntries(section, entries)), perPage)) {
      const feeds = [{ title: `${section.name} · ${site.title}`, href: section.feedPath }];
      const ordered: ListData = { ...list, pinnedFirst: section.type === "post" };
      page(path, listHead(site, section.name, path, [{ name: site.title, path: "/" }, { name: section.name, path: section.path }], defaults, section.sectionDescription, feeds), (context) => theme.section(context, section, ordered));
    }
  }
  notesPages(input, base, page);
  for (const { term, entries } of tagGroups(base.entries)) {
    const tagged = entries.sort(newestFirst);
    const sectionPath = mainSectionOf(tagged);
    const feeds = term.feedPath ? [{ title: `Tagged ${term.name} · ${site.title}`, href: term.feedPath }] : [];
    for (const { path, list } of paginate(term.path ?? tagPath(term.slug), tagged, site.reading.postsPerPage)) {
      page(path, listHead(site, `Tagged ${term.name}`, path, [{ name: site.title, path: "/" }, { name: term.name, path: term.path ?? path }], defaults, "", feeds), (context) => theme.tag(context, term, list), { sectionPath });
    }
  }
  for (const { author, entries } of authorGroups(base.entries)) {
    const written = entries.sort(newestFirst);
    const sectionPath = mainSectionOf(written);
    for (const { path, list } of paginate(author.path, written, site.reading.postsPerPage)) {
      page(path, listHead(site, author.name, path, [{ name: site.title, path: "/" }, { name: author.name, path: author.path }], defaults, author.bio), drawAuthorPage(base, author, sectionPath, list), { sectionPath });
    }
  }

  // A page, post or section the owner already has at /privacy stays: generated text never replaces it.
  if (site.privacyPath && !files.has(site.privacyPath)) {
    const policy = policyPage(input, base, files.has(CONTACT_PAGE_PATH));
    page(site.privacyPath, policy.head, policy.render);
  }
  // An entry published at /search before the address was reserved keeps it, and the site has no search page.
  if (site.search && !files.has(SEARCH_PATH)) {
    const shell = searchShell(base, input.builtAt);
    page(SEARCH_PATH, shell.head, shell.render);
  }
  return standalone;
}

/**
 * The theme preview: the page at `path` (or the theme's not-found page) drawn from a build input,
 * through the same page code as renderSite, with the preview's stylesheets under `stylesheetPrefix`.
 * Only the page asked for is drawn; the others are only marked, so the privacy policy still knows
 * whether the site has a contact page. Like the draft preview it posts nothing and counts no visit.
 */
export async function renderPagePreview(input: BuildInput, path: string, stylesheetPrefix: string, loadAsset: AssetLoader = noAssets): Promise<{ body: string; found: boolean }> {
  const base = await renderBase(input, { kind: "preview", prefix: stylesheetPrefix, loadAsset });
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
export async function renderEntryPreview(input: BuildInput, working: PublicationData & { publicationId: string }, stylesheetPrefix: string, loadAsset: AssetLoader = noAssets, headScripts: string[] = []): Promise<RenderedFile> {
  const substituted: BuildInput = { ...input, entries: [...input.entries.filter((publication) => publication.entryId !== working.entryId), working] };
  const base = await renderBase(substituted, { kind: "preview", prefix: stylesheetPrefix, loadAsset });
  const entry = base.entries.find((candidate) => candidate.id === working.entryId);
  if (!entry) throw new Error("The previewed entry is missing from its own build input.");
  const view = entryView(substituted, base, entry, (substituted.comments ?? []).filter((comment) => comment.entryId === entry.id), true);
  const context = withoutVisitorServices(base.contextFor(entry.path, listPathOf(entry, base.sections)));
  return { body: renderDocument(context, view.head, view.render(context), { stylesheets: base.stylesheets, headScripts }), contentType: HTML_TYPE };
}

/**
 * Old addresses point at their entry's current address. A redirect is dropped when its entry is not
 * published, when it would point at itself, or when the old address is reserved or now a page.
 */
function resolveRedirects(input: BuildInput, entries: PublishedEntry[], files: Map<string, RenderedFile>): RenderedSite["redirects"] {
  const pathOf = new Map(entries.map((entry) => [entry.id, entry.path]));
  const redirects: RenderedSite["redirects"] = new Map();
  const blocked = (from: string, to: string) => to === from || files.has(from) || isReservedPath(from, input.adminPath) || (GENERATED_PATHS as readonly string[]).includes(from);
  for (const { from, entryId } of input.redirects) {
    const to = pathOf.get(entryId);
    if (!to || blocked(from, to)) continue;
    redirects.set(from, { to, code: 301 });
  }
  // Redirects added by hand or by an import were checked when they were added; a page that has since
  // taken the old address wins, as it does over an entry's old address.
  for (const { from, to } of input.customRedirects ?? []) {
    if (!blocked(from, to) && !redirects.has(from)) redirects.set(from, { to, code: 301 });
  }
  for (const from of OLD_FEED_PATHS) redirects.set(from, { to: RSS_PATH, code: 301 });
  return redirects;
}

