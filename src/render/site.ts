// Plans a whole site version from its build input: every page, list, tag archive and generated file, plus the theme's
// stylesheet and fonts as content-named files. Each planned file says what it is made from and can draw itself, so the
// Publisher draws only what changed (src/publisher/drawn.ts); renderSite draws them all. The draft preview draws one
// entry page with the same code (renderEntryPreview).

import { CONTENTS_MIN_HEADINGS, GENERATED_PATHS, NOTES_PATH, SEARCH_LIMITS } from "../config";
import { plainExcerpt } from "../lib/excerpt";
import { html, raw, type SafeHtml } from "../lib/html";
import { isReservedPath, slugify, tagPath } from "../lib/paths";
import { termSlug } from "../lib/term-slugs";
import { sha256Hex } from "../lib/crypto";
import { renderDocument, markCurrent, type HeadInfo } from "./document";
import { type FontFaceSource, styleVariables } from "./style-variables";
import { atomFeed, type FeedInfo, llmsFull, llmsIndex, type PiecedFile, robotsTxt, rssFeed, securityTxt, siteFeed, sitemapXml, wholeText } from "./generated";
import type { BuildInput, MediaInfo, PublicationData } from "./input";
import { renderGallery } from "./body";
import { EntryTexts, LATEST_READ, TAGS_READ, type TextStore } from "./entry-text";
import { GALLERY_LAYOUTS, isGalleryImages, type GalleryImage, type GalleryLayout } from "../content/body";
import { COPY_SCRIPT } from "../lib/copy-script";
import { commentsData, contactFormData, CONTACT_PAGE_PATH } from "./comments";
import { hasOwnPage, parseFields } from "./entry-fields";
import { layoutOf } from "../theme-format/data";
import { newsletterFormData } from "./newsletter";
import { policyEntry, policyFacts, PRIVACY_PATH } from "./privacy";
import { publishedVideos, type VideoServices } from "./videos";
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
import type { TemplateName } from "../theme-format/schema";
import { bundledName, bundledPaths, bundledStyle, isBundled, themeFor, type ThemeStyle } from "../../themes/index";
import { loadUploadedTheme } from "../theme-upload/load";
import { DEFAULT_FEED_ITEMS } from "../config";
import { authorPath, type SocialHandles, type StoredProfile, websiteUrl } from "../content/profiles";
import { KAKU_FONTS } from "../fonts/catalogue";
import { FACE_OF, fontFamiliesOf, fontSource } from "../fonts/fonts";
import { searchIndexFile } from "../search/index";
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

/** A part of a long file that belongs to one entry, kept from one build to the next. */
export interface PlannedPiece {
  publicationId: string;
  madeFrom: string;
  draw: () => string;
}

/** A file of a site version before it is drawn. */
export interface PlannedFile extends Omit<RenderedFile, "body"> {
  /** Everything it is made from besides PlannedSite.shared and what EntryTexts notes, as text. Null for a file cheap enough to draw every time. */
  madeFrom: (() => string) | null;
  /** The published copies whose texts it shows, so that they can be read before it is drawn. */
  texts: string[];
  /** A page that asks not to be indexed, which the sitemap leaves out. */
  noindex?: boolean;
  draw: () => string | Uint8Array | Promise<Uint8Array>;
  /** The parts of a file that has one for each entry; its `draw` puts them together. */
  pieces?: { kind: string; before: string; between: string; after: string; parts: PlannedPiece[] };
}

/** The input of a single public route, independent of the chosen theme. */
export interface PageWindow {
  editableId?: string;
  ids: string[];
  list?: Pick<ListData, "total" | "pagination">;
  mainSection?: string | null;
  position?: number;
  section?: string;
}

export interface CollectionFacts {
  tags: TermRef[];
  totals: Record<string, number>;
  latest: Record<string, string[]>;
  home: Record<string, string[]>;
  notes: number;
  contact: boolean;
}

export interface PageDesign {
  stylesheets: string[];
  assetUrls: Record<string, string>;
}

export interface SinglePage {
  navigation?: SafeHtml[];
  path: string;
  window: PageWindow;
  facts: CollectionFacts;
  design?: PageDesign;
  preview?: boolean;
}

export interface PlannedSite {
  design: PageDesign;
  windows: Map<string, PageWindow>;
  collections: () => CollectionFacts;
  files: Map<string, PlannedFile>;
  notFound: PlannedFile;
  redirects: RenderedSite["redirects"];
  /** What every page is made from: the site's settings and menus, the theme and its files, and the year. */
  shared: string;
  texts: EntryTexts;
}

/** What a build brings along from the builds before it. */
export interface BuildMemory {
  texts: TextStore;
  /** The address of a theme file or font by its source, from when it was last read. */
  assetPathOf(source: string): string | null;
  keepAssetPath(source: string, path: string): void;
  /** The video services the published pages embed. */
  videos: VideoServices;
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
  const slugs = new Map<string, string>();
  return name => {
    const known = slugs.get(name);
    if (known !== undefined) return known;
    const slug = termSlug("tag", name, holders);
    slugs.set(name, slug);
    return slug;
  };
}

/** How many published posts, notes and projects carry each tag, by slug, with the name the first of them used. */
function tagCounts(input: BuildInput, slugOf = tagSlugger(input)): Map<string, { name: string; count: number }> {
  const counts = new Map<string, { name: string; count: number }>();
  for (const publication of input.entries) {
    if (!isTagged(publication.type)) continue;
    for (const name of new Set(publication.tags)) {
      const slug = slugOf(name);
      const seen = counts.get(slug);
      if (seen) seen.count++;
      else counts.set(slug, { name, count: 1 });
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
  // Keep the lazy text and photo getters on the original entry.
  return listed.map(entry => Object.create(entry, { cover: { value: entry.photoCover, enumerable: true } }) as PublishedEntry);
}

// A list may use only the titles. Share the lazy accessors between entries
// instead of creating a separate closure and descriptor for each field.
// Template data is still built by entryData, which exposes only public fields.
const sourcePublication = Symbol("publication");
const entryTexts = Symbol("texts");
class PublicationView implements PublishedEntry {
  private readonly [sourcePublication]: BuildInput["entries"][number];
  private readonly [entryTexts]: EntryTexts;
  readonly id;
  readonly type;
  readonly path;
  readonly section;
  readonly subtitle;
  readonly format;
  readonly gallery;
  readonly excerpt;
  readonly coverStyle: PublishedEntry["coverStyle"];
  readonly coverCaption;
  readonly pageWidth: PublishedEntry["pageWidth"];
  readonly seoTitle;
  readonly seoDescription;
  readonly previewTitle;
  readonly previewDescription;
  readonly fields;
  readonly tags;
  readonly category: TermRef | null;
  readonly author;
  readonly authorProfile?: AuthorProfile;
  readonly publishedAt;
  readonly updatedAt;
  readonly pinned;
  readonly menuOrder;
  private readonly ownCover;
  private readonly projectCover;

  constructor(
    publication: BuildInput["entries"][number],
    input: BuildInput,
    texts: EntryTexts,
    counts: ReadonlyMap<string, { count: number }>,
    slugOf: (name: string) => string,
    profiles: Map<string, AuthorProfile>,
  ) {
    this[sourcePublication] = publication;
    this[entryTexts] = texts;
    this.id = publication.entryId;
    this.type = publication.type;
    this.path = publication.path;
    this.section = publication.section;
    this.subtitle = publication.subtitle;
    const fields = this.fields = parseFields(publication.fields_json);
    this.format = formatOf(publication, fields);
    const project = this.type === "project";
    const cover = mediaRef(ownValue(input.media, publication.cover_media_id ?? ""));
    this.ownCover = project && publication.cover_media_id == null ? mediaRef(ownValue(input.media, projectIconId(publication.fields_json) ?? "")) : cover;
    this.projectCover = project ? cover ?? projectGalleryCover(fields, texts.picture) ?? this.ownCover : null;
    this.gallery = project ? projectGallery(fields, texts.picture) : raw("");
    this.excerpt = publication.excerpt;
    this.coverStyle = this.format === "photo" ? "none" : fields.cover === "inline" || fields.cover === "none" ? fields.cover : "full";
    this.pageWidth = fields.width === "wide" || fields.width === "full" ? fields.width : "standard";
    this.coverCaption = typeof fields.coverCaption === "string" ? fields.coverCaption.trim() : "";
    this.seoTitle = publication.seo_title;
    this.seoDescription = publication.seo_description;
    this.previewTitle = publication.preview_title;
    this.previewDescription = publication.preview_description;
    this.tags = publication.tags.map(name => tagRef(name, slugOf(name), counts));
    this.category = publication.category ? { kind: "category", name: publication.category, slug: slugify(publication.category, 60), path: null } : null;
    const id = publication.author_id;
    const profile = id && input.authors?.[id];
    if (profile) {
      this.authorProfile = profiles.get(id) ?? authorProfile(profile, input);
      profiles.set(id, this.authorProfile);
    }
    this.author = this.authorProfile?.name || publication.author;
    this.publishedAt = publication.published_at;
    this.updatedAt = publication.updated_at;
    this.pinned = publication.pinned === 1;
    this.menuOrder = publication.menu_order;
  }

  private get facts() { return this[entryTexts].factsOf(this[sourcePublication]); }
  get title() { return this.type === "note" ? this.facts.noteTitle || "Note" : this[sourcePublication].title || "Untitled"; }
  get html() { return this[entryTexts].bodyOf(this[sourcePublication]).html; }
  get text() { return this[entryTexts].bodyOf(this[sourcePublication]).text; }
  get onlyPhotos() { return this.facts.onlyPhotos; }
  get photoCount() { return this.facts.photos.length; }
  get firstPhoto() {
    for (const src of this.facts.photos) {
      const picture = this[entryTexts].picture(src);
      if (picture) return picture;
    }
    return null;
  }
  get cover() { return this.ownCover ?? (this.format === "photo" ? this.firstPhoto : null); }
  get photoCover() { return this.type === "project" ? this.projectCover : this.cover; }
  get readingMinutes() { return this.facts.readingMinutes; }
  get contents() {
    if (this.type !== "post" || this.fields.contents === false) return [];
    const { contents } = this.facts;
    return contents.length >= CONTENTS_MIN_HEADINGS ? contents : [];
  }
}

function siteData(input: BuildInput, counts = tagCounts(input), tags?: SiteData["tags"]): SiteData {
  const { general, reading, seo, appearance, privacy } = input.settings;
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
    tags: tags ?? [...counts].sort(([, a], [, b]) => b.count - a.count || a.name.localeCompare(b.name)).map(([slug, { name }]) => tagRef(name, slug, counts)),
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
    ...(siteSearchData(reading.search ?? DEFAULT_SETTINGS.reading.search) ? { search: siteSearchData(reading.search ?? DEFAULT_SETTINGS.reading.search, input.remoteSearch)! } : {}),
  };
}

/**
 * A preview is for one signed-in person under the admin's policy, so it carries no analytics that
 * would count the visit and no cookie notice. The theme preview draws the newsletter form (see FormUse).
 */
function withoutVisitorServices(context: PageContext, formUse: Exclude<FormUse, "open">): PageContext {
  const { webAnalyticsToken: _webAnalytics, googleAnalyticsId: _googleAnalytics, cookieNotice: _cookieNotice, newsletter, ...site } = context.site;
  return { ...context, site: { ...site, ...(newsletter && formUse === "drawn" ? { newsletter: { ...newsletter, turnstileSiteKey: "" } } : {}) } };
}

const DATE_OPTIONS: Record<SiteData["dateFormat"], Intl.DateTimeFormatOptions> = {
  "d MMMM yyyy": { day: "numeric", month: "long", year: "numeric" },
  "MMMM d, yyyy": { month: "long", day: "numeric", year: "numeric" },
  "yyyy-MM-dd": { year: "numeric", month: "2-digit", day: "2-digit" },
};

// DateTimeFormat also owns native ICU data. Reuse only the current pair.
let lastDateFormat: { locale: string; zone: string; format: Intl.DateTimeFormat } | undefined;
export function dateFormatter(site: SiteData): (iso: string) => string {
  const locale = site.dateFormat === "MMMM d, yyyy" ? "en-US" : site.dateFormat === "yyyy-MM-dd" ? "en-CA" : "en-GB";
  const previous = lastDateFormat;
  if (previous && previous.locale === locale && previous.zone === site.timeZone) return (iso) => previous.format.format(new Date(iso));
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat(locale, { ...DATE_OPTIONS[site.dateFormat], timeZone: site.timeZone });
  } catch {
    format = new Intl.DateTimeFormat(locale, { ...DATE_OPTIONS[site.dateFormat], timeZone: "UTC" });
  }
  lastDateFormat = { locale, zone: site.timeZone, format };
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

/** The entries each entry is listed among, in list order: its section's posts, the projects or the notes. Each list is put in order once. */
function neighbours(entries: readonly PublishedEntry[]): (entry: PublishedEntry) => { list: PublishedEntry[]; index: number } {
  const listOf = (entry: PublishedEntry) => (entry.type === "post" ? `post:${entry.section}` : entry.type);
  const lists = new Map<string, PublishedEntry[]>();
  const places = new Map<string, number>();
  for (const entry of entries) {
    const list = lists.get(listOf(entry));
    if (list) list.push(entry);
    else lists.set(listOf(entry), [entry]);
  }
  for (const [name, list] of lists) list.sort(name === "project" ? byMenuOrder : newestFirst).forEach((entry, index) => places.set(entry.id, index));
  return (entry) => ({ list: lists.get(listOf(entry)) ?? [], index: places.get(entry.id) ?? -1 });
}

function relatedTo(entry: PublishedEntry, { neighboursOf, texts, single }: Pick<RenderBase, "neighboursOf" | "texts" | "single">): RelatedEntries {
  const basePosition = single?.window.position;
  if (entry.type === "page") return { newer: null, older: null, latest: [] };
  const { list, index } = neighboursOf(entry);
  // A project without a page of its own has no address to link to, so the links pass over it.
  const nearest = (from: number, step: 1 | -1): PublishedEntry | null => {
    for (let at = from; list[at]; at += step) if (hasOwnPage(list[at]!)) return list[at]!;
    return null;
  };
  return {
    newer: nearest(index - 1, -1),
    older: nearest(index + 1, 1),
    ...(entry.type === "project" ? { position: basePosition ?? index + 1 } : {}),
    get latest() {
      if (entry.type !== "post") return [];
      texts.note(`${LATEST_READ}${entry.section}`);
      return list.slice(0, LATEST_STRIP + 1).filter((candidate) => candidate.id !== entry.id).slice(0, LATEST_STRIP);
    },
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

type Files = Map<string, PlannedFile>;

export const assetPath = async (name: string, bytes: Uint8Array): Promise<string> => `${ASSET_PREFIX}${(await sha256Hex(bytes)).slice(0, HASHED_NAME_CHARS)}${name.includes(".") ? name.slice(name.lastIndexOf(".")) : ""}`;

/** A file named by its content: the name says everything it is made from. */
const contentNamed = (path: string, contentType: string, draw: PlannedFile["draw"]): PlannedFile => ({ contentType, immutable: true, madeFrom: () => path, texts: [], draw });

async function sharedScripts(input: BuildInput, site: SiteData, files: Files) {
  const visitorScript = site.googleAnalyticsId || site.cookieNotice ? await hashedAsset(files, "visitor.js", VISITOR_SCRIPT, SCRIPT_TYPE) : undefined;
  // Copy link and Share… need a script; a page whose theme drew them says so in its result.
  const shareScript = input.settings.reading.sharing?.enabled ? await hashedAsset(files, "share.js", SHARE_SCRIPT, SCRIPT_TYPE) : undefined;
  // The live search script loads only on pages whose theme drew the search box; without it the box's
  // button is a plain link to the results page.
  const searchScript = site.search ? await hashedAsset(files, "search.js", LIVE_SEARCH_SCRIPT, SCRIPT_TYPE) : undefined;
  const pageAssets = await kakuPageAssets(files);
  return {visitorScript, shareScript, searchScript, pageAssets};
}

/** A backup or a CSS request only needs the design's files, never a route plan. */
export async function planDesign(input: BuildInput, loadAsset: AssetLoader, memory: BuildMemory) {
  const files: Files = new Map();
  const site = siteData(input);
  const theme = await styleOf(input, loadAsset, !loadAsset.deploymentAssets);
  const { stylesheets, assetUrls } = await themeFiles(theme, input, site, files, loadAsset, memory);
  await sharedScripts(input, site, files);
  await includeEntryScripts(files);
  return { files, design: { stylesheets, assetUrls: Object.fromEntries(assetUrls) } };
}

/** A note or comment-enabled post may arrive after an empty release. */
export async function includeEntryScripts(files: Files) {
  await hashedAsset(files, "copy.js", COPY_SCRIPT, SCRIPT_TYPE);
  await hashedAsset(files, "relative-time.js", RELATIVE_TIME_SCRIPT, SCRIPT_TYPE);
  await hashedAsset(files, "form-draft.js", FORM_DRAFT_SCRIPT, SCRIPT_TYPE);
}

// These are constant scripts shipped with the renderer. A page only needs
// their URLs. Encode and hash a script once per isolate.
const scripts = new Map<string, { body: string; path: string; bytes: Uint8Array }>();
async function hashedAsset(files: Files, name: string, body: string, contentType: string): Promise<string> {
  const previous = contentType === SCRIPT_TYPE ? scripts.get(name) : undefined;
  const known = previous?.body === body ? previous : null;
  const bytes = known?.bytes ?? new TextEncoder().encode(body);
  const path = known?.path ?? await assetPath(name, bytes);
  if (!known && contentType === SCRIPT_TYPE && scripts.size < 12 && bytes.length <= 64 * 1024) scripts.set(name,{body,path,bytes});
  files.set(path, contentNamed(path, contentType, () => bytes));
  return path;
}

/** Copies one of the theme's files or a font. One whose address is known from an earlier build is read only when it has to be stored again. Null when it is missing. */
async function copiedAsset(files: Files, name: string, source: string, contentType: string, loadAsset: AssetLoader, memory: BuildMemory | null, compiled?: string): Promise<string | null> {
  const known = compiled ?? memory?.assetPathOf(source);
  const bytes = known ? null : await loadAsset(source);
  if (!known && !bytes) return null;
  const path = known ?? (await assetPath(name, bytes!));
  if (!compiled) memory?.keepAssetPath(source, path);
  files.set(path, contentNamed(path, contentType, async () => {
    const read = bytes ?? await loadAsset(source);
    if (!read) throw new Error(`${source} is missing.`);
    return read;
  }));
  return path;
}

/** The theme's stylesheet with its name (DocumentAssets.theme) and each asset(name) pointing at its address, or at nothing when the asset is missing. */
export const themeCss = (name: string, theme: Pick<Theme,"css">, assetUrls: ReadonlyMap<string, string>): string =>
  `:root{--kaku-theme:${name};}\n` +
  theme.css.replace(/asset\(([a-z0-9._/-]+)\)/gi, (_match, name: string) => (assetUrls.has(name) ? `url("${assetUrls.get(name)}")` : "local(none)"));

/** The part of the build input that stylesheets are made from. */
export type StyleInput = Pick<BuildInput, "settings" | "fonts" | "uploadedThemeScripts">;

export const fontFamiliesInCss = (css: string) => [...css.matchAll(/@font-face\s*\{[^}]*?font-family:\s*"([^"]+)"/g)].map((match) => match[1]);

/**
 * The font files the site's style needs and the theme's own stylesheet does not have, each with the
 * address it is copied from: the owner's uploads, and fonts that ship with another theme.
 */
function addedFaces(input: StyleInput, theme: ThemeStyle): FontFaceSource[] {
  const uploads = new Map((input.fonts ?? []).map((font) => [font.family, font]));
  const inTheme = new Set(bundledPaths(theme)?.families ?? fontFamiliesInCss(theme.css));
  return fontFamiliesOf(input.settings.appearance).flatMap((family): FontFaceSource[] => {
    const upload = uploads.get(family);
    if (upload) return upload.styles.map((style) => ({ family, weight: FACE_OF[style].weight, slant: FACE_OF[style].style, url: fontSource(upload.id, style) }));
    return inTheme.has(family) || !Object.hasOwn(KAKU_FONTS, family) ? [] : KAKU_FONTS[family]!.map((face) => ({ family, ...face }));
  });
}

/** Copies the theme's files, the uploaded fonts in use and the stylesheets into the site version and returns the stylesheet links. */
async function themeFiles(theme: ThemeStyle, input: BuildInput, site: SiteData, files: Files, loadAsset: AssetLoader, memory: BuildMemory | null): Promise<{ stylesheets: string[]; assetUrls: Map<string, string> }> {
  const assetUrls = new Map<string, string>();
  const compiled = loadAsset.deploymentAssets ? bundledPaths(theme) : undefined;
  for (const [name, asset] of Object.entries(theme.assets)) {
    // Deployed files are content-addressed at build time. A reader only
    // fetches the bytes of the one file actually requested.
    const path = await copiedAsset(files, name, asset.source, asset.contentType, loadAsset, memory, compiled?.assets[name]);
    // A missing font leaves the CSS fallback stack in charge rather than failing the whole build.
    if (path) assetUrls.set(name, path);
  }
  // The added fonts are copied too, so a site version keeps its fonts after one is removed.
  const faces: FontFaceSource[] = [];
  for (const face of addedFaces(input, theme)) {
    const path = await copiedAsset(files, `${face.slant === "normal" ? face.weight : face.slant}.woff2`.replace(/ /g, "-"), face.url, "font/woff2", loadAsset, memory);
    if (path) faces.push({ ...face, url: path });
  }
  const css = () => themeCss(nameOf(theme, input), theme, assetUrls);
  const sheet = compiled?.stylesheet ?? await hashedAsset(files, "theme.css", css(), "text/css; charset=utf-8");
  if (compiled) files.set(sheet, contentNamed(sheet, "text/css; charset=utf-8", async () => {
    const bytes = await loadAsset(compiled.source);
    if (!bytes) throw Error("Missing compiled stylesheet " + compiled.source);
    return bytes;
  }));
  return { stylesheets: [sheet, await hashedAsset(files, "style.css", styleVariables(site.appearance, theme.manifest, faces), "text/css; charset=utf-8")], assetUrls };
}

/**
 * The draft preview's stylesheets, keyed by their address under `prefix`. They are the build's two
 * stylesheets with each theme asset pointing at the static copy Kaku already serves under /_kaku/,
 * so a preview has its styles and fonts before the first publish and right after a theme change,
 * when no site version holds the content-named copies yet. The name is the content hash, so a page
 * drawn under one theme never picks up a stylesheet rendered for another.
 */
export async function previewStylesheets(input: StyleInput, prefix: string, loadAsset: AssetLoader = noAssets): Promise<Map<string, string>> {
  const theme = await styleOf(input, loadAsset, true);
  const assetUrls = new Map(Object.entries(theme.assets).map(([name, asset]) => [name, asset.source]));
  const sheets = new Map<string, string>();
  // The preview links uploaded fonts where Kaku serves them, as it links the theme's fonts.
  for (const css of [themeCss(nameOf(theme, input), theme, assetUrls), styleVariables(input.settings.appearance, theme.manifest, addedFaces(input, theme))]) {
    sheets.set(`${prefix}${(await sha256Hex(new TextEncoder().encode(css))).slice(0, HASHED_NAME_CHARS)}.css`, css);
  }
  return sheets;
}

/** Reads one of Kaku's static files; null when it is missing. */
export type AssetLoader = ((source: string) => Promise<Uint8Array | null>) & { deploymentAssets?: boolean };

/** A loader with no files, for renders that never meet an uploaded theme, such as tests of bundled themes. */
const noAssets: AssetLoader = async () => null;

/**
 * The theme a render draws with: an uploaded theme's version, read through `loadAsset` from the
 * site's own bucket, or a bundled theme. An uploaded version whose files are gone falls back the way
 * an unknown name does in themeFor.
 */
async function styleOf(input: StyleInput, loadAsset: AssetLoader, raw: boolean): Promise<ThemeStyle> {
  const name = input.settings.appearance.theme;
  return isBundled(name) ? bundledStyle(name, raw) : themeOf(input, loadAsset);
}

function viewFor(input: BuildInput, entries: PublishedEntry[], path: string): TemplateName {
  if (path === "/") {
    const shows = homeShowsOf(input.settings.reading);
    if (shows.kind === "latest" && input.settings.reading.sections.some(s => s.type === "post" && s.path === shows.section)) return "list";
    return staticHomeEntry(input, entries) ? "page" : "home";
  }
  const own = entries.find(e => e.path === path);
  if (own) return own.type;
  if (path === SEARCH_PATH) return "search";
  if (path === PRIVACY_PATH) return "page";
  if (path === NOTES_PATH || path.startsWith(NOTES_PATH + "/page/")) return "notes";
  if (path.startsWith("/author/")) return "author";
  if (path.startsWith("/tag/")) return "tag";
  return "list";
}

async function themeOf(input: StyleInput, loadAsset: AssetLoader, view?: TemplateName): Promise<Theme> {
  const name = input.settings.appearance.theme;
  return (await loadUploadedTheme(name, loadAsset, input.uploadedThemeScripts ?? [])) ?? themeFor(name, view);
}

/** The setting value of the theme that draws: the site's own, unless its files are gone and themeFor stood in. */
const nameOf = (theme: ThemeStyle, input: StyleInput): string => bundledName(theme) ?? input.settings.appearance.theme;

/** What every page of one render shares: the site, its theme files and the entries as themes see them. */
interface RenderBase {
  files: Files;
  site: SiteData;
  theme: Theme;
  stylesheets: string[];
  entries: PublishedEntry[];
  sections: SectionInfo[];
  defaults: HeadDefaults;
  texts: EntryTexts;
  neighboursOf: ReturnType<typeof neighbours>;
  single?: SinglePage;
  /** What an entry shows anywhere, as text: its published copy, which never changes, and what the site adds to it. */
  refOf: (entry: PublishedEntry) => string;
  /** The id of the published copy an entry shows. */
  copyOf: (entry: PublishedEntry) => string;
  assetUrls: ReadonlyMap<string, string>;
  memory: BuildMemory | null;
  /** `sectionPath` is the list the page belongs to, whose menu link is marked with it. */
  contextFor: (path: string, sectionPath?: string | null) => PageContext;
}

/** Where a render's theme files come from: stored with the site version, or served for the preview. */
type ThemeSource = { kind: "build"; loadAsset: AssetLoader; memory: BuildMemory | null } | { kind: "preview"; prefix: string; loadAsset: AssetLoader; view?: TemplateName };

/** The data every template receives: the site, its published entries and its sections with their totals. */
export function renderData(input: BuildInput, textStore: TextStore | null = null, facts?: CollectionFacts): Pick<RenderBase, "site" | "entries" | "sections" | "texts"> {
  const slugOf = tagSlugger(input);
  const counts = tagCounts(input, slugOf);
  const site = siteData(input, counts, facts?.tags);
  const byUrl = new Map(Object.values(input.media).map((media) => [media.url, media]));
  const texts = new EntryTexts(byUrl, mediaRef, input.settings.integrations?.support ?? null, textStore);
  texts.values.set(TAGS_READ, () => JSON.stringify(site.tags));
  const profiles = new Map<string, AuthorProfile>();
  const entries = input.entries.map((publication) => new PublicationView(publication, input, texts, counts, slugOf, profiles));
  const sections = input.settings.reading.sections.map(({ description, ...section }) => ({ ...section, sectionDescription: description ?? "", total: facts ? facts.totals[section.path] ?? 0 : sectionEntries(section, entries).length, feedPath: feedPathOf(section.path) }));
  return { site, entries, sections, texts };
}

/** RenderBase.refOf. An entry's reading time, photos and title as a note follow from its text, which its published copy names. */
function entryRefs(input: BuildInput): RenderBase["refOf"] {
  const copies = new Map(input.entries.map((copy) => [copy.entryId, copy]));
  const refs = new Map<string, string>();
  return (entry) => {
    const known = refs.get(entry.id);
    if (known !== undefined) return known;
    const copy = copies.get(entry.id);
    const pictures = [copy?.cover_media_id, copy?.type === "project" ? projectIconId(copy.fields_json) : null].map((id) => ownValue(input.media, id ?? "") ?? null);
    const ref = JSON.stringify([copy?.publicationId, entry.menuOrder, entry.author, entry.authorProfile ?? null, pictures, entry.gallery.value, entry.type === "project" ? entry.photoCover : null, entry.tags.map((tag) => [tag.name, tag.path])]);
    refs.set(entry.id, ref);
    return ref;
  };
}

/**
 * A menu keeps the address an entry had when it was added. Its link follows the entry to a new address, as the
 * redirect from the old one does, so it is marked as current there. An address that is a page today stays as it is.
 */
export function followMovedEntries(menu: MenuLink[], input: BuildInput, entries: PublishedEntry[]): MenuLink[] {
  const pathOf = new Map(entries.map((entry) => [entry.id, entry.path]));
  const taken = new Set(pathOf.values());
  const movedTo = new Map(input.redirects.filter(({ from }) => !taken.has(from)).map(({ from, entryId }) => [from, pathOf.get(entryId)]));
  const follow = (link: MenuLink): MenuLink => ({ ...link, url: movedTo.get(link.url) ?? link.url, children: link.children.map(follow) });
  return menu.map(follow);
}

async function renderBase(input: BuildInput, source: ThemeSource, single?: SinglePage): Promise<RenderBase> {
  const files: Files = new Map();
  const memory = source.kind === "build" ? source.memory : null;
  const { site: stored, entries, sections, texts } = renderData(input, memory?.texts, single?.facts);
  const site: SiteData = { ...stored, menus: { header: followMovedEntries(stored.menus.header, input, entries), footer: followMovedEntries(stored.menus.footer, input, entries) } };
  if (single) {
    const counts = new Map(site.tags.map((tag) => [tag.slug, tag.count]));
    for (const entry of entries) for (const tag of entry.tags) tag.count = counts.get(tag.slug) ?? tag.count;
  }
  const view = source.loadAsset.deploymentAssets
    ? single ? viewFor(input, entries, single.path) : source.kind === "preview" ? source.view : undefined
    : undefined;
  const theme = await themeOf(input, source.loadAsset, view);
  const { stylesheets, assetUrls } =
    single?.design && source.kind === "build" ? { stylesheets: single.design.stylesheets, assetUrls: new Map(Object.entries(single.design.assetUrls)) } : source.kind === "build"
      ? await themeFiles(theme, input, site, files, source.loadAsset, memory)
      : { stylesheets: [...(await previewStylesheets(input, source.prefix, source.loadAsset)).keys()], assetUrls: new Map(Object.entries(theme.assets).map(([name, asset]) => [name, asset.source])) };
  const neighboursOf = neighbours(entries);
  const refOf = entryRefs(input);
  for (const section of new Set(entries.filter((entry) => entry.type === "post").map((entry) => entry.section))) {
    texts.values.set(`${LATEST_READ}${section}`, () => neighboursOf(entries.find((entry) => entry.type === "post" && entry.section === section)!).list.slice(0, LATEST_STRIP + 1).map(refOf).join("\n"));
  }
  const formatDate = dateFormatter(site);
  const copies = new Map(input.entries.map((copy) => [copy.entryId, copy.publicationId]));
  return {
    files,
    single,
    site,
    theme,
    stylesheets,
    entries,
    sections,
    defaults: headDefaults(input),
    texts,
    neighboursOf,
    refOf,
    copyOf: (entry) => copies.get(entry.id) ?? "",
    assetUrls,
    memory,
    contextFor: (path, sectionPath = null) => ({ site: { ...site, get tags() { texts.note(TAGS_READ); return site.tags; }, menus: { header: markCurrent(site.menus.header, path, sectionPath), footer: markCurrent(site.menus.footer, path, sectionPath) } }, path, formatDate, asset: (name) => assetUrls.get(name) ?? "" }),
  };
}

type PageRender = (context: PageContext) => ReturnType<Theme["notFound"]>;

/**
 * One entry's page, as the site version and the draft preview both draw it. A preview shows the
 * entry's comments with the form closed and leaves the contact form out, so the page posts nothing.
 */
interface EntryView {
  /** Reads the entry's text where a head or a link needs it. */
  page: () => { head: HeadInfo; render: PageRender };
  forms: boolean;
  showsComments: boolean;
  /** What the page is made from, for PlannedFile.madeFrom. */
  madeFrom: () => string[];
}

/**
 * What a page's forms do: they work on the site; the theme preview draws them, so their colours can be
 * seen, but nothing can be sent from there; the draft preview leaves them out.
 */
type FormUse = "open" | "drawn" | "none";

function entryView(input: BuildInput, base: RenderBase, entry: PublishedEntry, stored: readonly StoredComment[], formUse: FormUse): EntryView {
  const commentSettings = input.settings.reading.comments ?? DEFAULT_SETTINGS.reading.comments;
  const { checks: formChecks, aiProvider } = input.settings.integrations ?? {};
  // Without a key the bot check is not drawn: a preview has nobody to check.
  const turnstileSiteKey = formUse === "open" ? (input.turnstileSiteKey ?? "") : "";
  const found = commentsData(entry, stored, commentSettings, turnstileSiteKey, Date.parse(input.builtAt), formChecks?.comments, aiProvider);
  if (found && input.commentTotal !== undefined) found.count = input.commentTotal;
  const comments = found && formUse === "none" ? { ...found, open: false } : found;
  const contactForm = formUse !== "none" && entry.path === CONTACT_PAGE_PATH && entry.type === "page" && input.settings.email?.contactForm ? contactFormData(turnstileSiteKey, input.settings.general.contactEmail, formChecks?.messages, aiProvider) : undefined;
  const page = () => {
    const share = shareData(input.settings.reading.sharing, entry, listPathOf(entry, base.sections), base.site.origin);
    // Assigned to and not copied: only a theme that shows the latest posts reads them.
    const related = Object.assign(relatedTo(entry, base), comments ? { comments } : {}, { share });
    const head = entryHead(base.site, entry, base.defaults);
    return { head: formUse === "open" ? head : { ...head, noindex: true }, render: (context: PageContext) => base.theme.entry({ ...context, ...(contactForm ? { contactForm } : {}) }, entry, related) };
  };
  return {
    page,
    forms: Boolean(comments?.open || contactForm),
    showsComments: Boolean(comments?.count),
    madeFrom: () => {
      const { newer, older, position } = relatedTo(entry, base);
      // Whether comments are open depends on the day, so the answer is in here and not only the setting.
      return [base.refOf(entry)].concat(newer ? base.refOf(newer) : "", older ? base.refOf(older) : "", JSON.stringify([position ?? 0, comments?.open ?? null, stored]));
    },
  };
}

/** The newest posts of the first posts section, which the search page offers when a query finds nothing. */
function recentForSearch(base: RenderBase): SearchShellData["recent"] {
  const section = base.sections.find((candidate) => candidate.type === "post");
  const entries = section ? [...sectionEntries(section, base.entries)].sort(newestFirst).slice(0, SEARCH_LIMITS.recentOnEmpty) : [];
  return section && entries.length > 0 ? { section, entries } : null;
}

/** A list as text, for PlannedFile.madeFrom. */
const listMadeFrom = (base: RenderBase, list: ListData, about: unknown): string[] => [JSON.stringify([about, list.total, list.pagination]), ...list.entries.map(base.refOf)];

/**
 * The search page as the site version stores it, with SEARCH_MARKER where the Worker writes the form
 * and results for each query (src/publisher/search.ts). A template theme draws it with search.html, or
 * list.html when it has none; a theme still in TypeScript without a search page uses its page drawing
 * with the marker as the page's text.
 */
function searchShell(base: RenderBase, recent: SearchShellData["recent"], builtAt: string): { head: HeadInfo; render: PageRender } {
  // Results pages are not indexed, as in WordPress and Ghost: they repeat what the entries say.
  const head: HeadInfo = { title: `Search · ${base.site.title}`, description: `Search ${base.site.title}`, path: SEARCH_PATH, noindex: true };
  const { search } = base.theme;
  if (search) return { head, render: (context) => search(context, { results: raw(SEARCH_MARKER), recent }) };
  const now = builtAt;
  const entry: PublishedEntry = {
    id: "search", type: "page", path: SEARCH_PATH, section: null, title: "Search", subtitle: "", html: raw(SEARCH_MARKER), text: "", onlyPhotos: false, format: "standard", firstPhoto: null, photoCount: 0, gallery: raw(""), excerpt: "", cover: null, photoCover: null, coverStyle: "none", coverCaption: "", pageWidth: "standard",
    seoTitle: "", seoDescription: "", previewTitle: "", previewDescription: "", fields: {}, tags: [], category: null, author: "", publishedAt: now, updatedAt: now, pinned: false, menuOrder: 0, readingMinutes: 1, contents: [],
  };
  return { head, render: (context) => base.theme.entry(context, entry, { newer: null, older: null, latest: [] }) };
}

/** The generated privacy policy, drawn by the theme's page template. */
function policyPage(input: BuildInput, base: RenderBase, hasContactPage: boolean): { make: () => { head: HeadInfo; render: PageRender }; madeFrom: () => string[] } {
  const contact = { pagePath: hasContactPage ? CONTACT_PAGE_PATH : null, email: input.settings.general.contactEmail };
  const { formatDate } = base.contextFor(PRIVACY_PATH);
  const settingsChangedAt = input.settings.privacy?.updatedAt ?? input.builtAt;
  // Which videos the pages embed is known once their texts are read, so it is asked for when the page is drawn.
  const about = () => {
    // Publishing a page can add or remove the videos part without any setting changing.
    const updatedAt = input.videosChangedAt && input.videosChangedAt > settingsChangedAt ? input.videosChangedAt : settingsChangedAt;
    return [policyFacts(input.settings), contact, base.memory?.videos ?? publishedVideos(input.entries), updatedAt] as const;
  };
  const make = () => {
    const entry = policyEntry(...about(), formatDate);
    return { head: entryHead(base.site, entry, base.defaults), render: (context: PageContext) => base.theme.entry({ ...context, policyPage: true }, entry, relatedTo(entry, base)) };
  };
  return { make, madeFrom: () => [JSON.stringify(about())] };
}

/** Draws every file of a site version. */
export async function renderSite(input: BuildInput, loadAsset: AssetLoader): Promise<RenderedSite> {
  const plan = await planSite(input, loadAsset);
  const drawn = async ({ madeFrom: _madeFrom, texts: _texts, noindex: _noindex, pieces: _pieces, draw, ...file }: PlannedFile): Promise<RenderedFile> => ({ body: await draw(), ...file });
  const files: RenderedSite["files"] = new Map();
  for (const [path, file] of plan.files) files.set(path, await drawn(file));
  return { files, notFound: await drawn(plan.notFound), redirects: plan.redirects };
}

/** Works out every file of a site version without drawing it. */
export async function planSite(input: BuildInput, loadAsset: AssetLoader, memory: BuildMemory | null = null, single?: SinglePage): Promise<PlannedSite> {
  const base = await renderBase(input, { kind: "build", loadAsset, memory }, single);
  const windows = new Map<string, PageWindow>();
  const design = { stylesheets: base.stylesheets, assetUrls: Object.fromEntries(base.assetUrls) };
  const collections = (): CollectionFacts => {
    const home: Record<string, string[]> = {};
    const latest: Record<string, string[]> = {};
    const notes = notesOf(base.entries);
    home[NOTES_PATH] = notes.slice(0, 20).map((e) => e.id);
    for (const section of base.sections) {
      const ordered = sectionEntries(section, base.entries);
      home[section.path] = (section.type === "project" ? ordered.filter(isActiveProject) : ordered.slice(0, Math.max(20, input.settings.reading.sections.find((s) => s.path === section.path)?.perPage ?? base.site.reading.postsPerPage))).map((e) => e.id);
      latest[section.path] = ordered.sort(newestFirst).slice(0, LATEST_STRIP + 1).map((e) => e.id);
    }
    return { home, latest, tags: base.site.tags, notes: notes.length, totals: Object.fromEntries(base.sections.map((s) => [s.path, s.total])), contact: files.has(CONTACT_PAGE_PATH) };
  };
  const { files, site, theme, stylesheets, contextFor } = base;
  // renderDocument adds the beacon to every page when the token is set, so every page needs the policy that allows it.
  // Google Analytics likewise: any page may load it, after Accept or at once.
  const analyticsFlags = { ...(site.webAnalyticsToken ? { analytics: true } : {}), ...(site.googleAnalyticsId ? { googleAnalytics: true } : {}) };
  const {visitorScript, shareScript, searchScript, pageAssets} = await sharedScripts(input, site, files);
  // loadUploadedTheme already leaves out the scripts of an uploaded theme whose owner has not turned
  // them on, so whatever scripts the theme still carries here are allowed to load.
  const themeScripts = themeScriptNames(theme, true).flatMap((name) => contextFor("/").asset(name) || []);
  const scriptsFor = (rendered: ReturnType<PageRender>, scripts: readonly string[] = []) => ({
    scripts: [...scripts, ...(rendered.shareScript && shareScript ? [shareScript] : []), ...(rendered.searchScript && searchScript ? [searchScript] : []), ...(rendered.contentsScript ? [pageAssets.contents] : []), ...themeScripts],
    headScripts: rendered.imageFrames ? [pageAssets.imageFrames] : [],
  });
  // A note's code snippet has a Copy button; only pages that show one load the script that works it.
  const copyScript = base.entries.some((entry) => entry.type === "note") ? await hashedAsset(files, "copy.js", COPY_SCRIPT, SCRIPT_TYPE) : undefined;
  const document = (path: string, head: HeadInfo, render: PageRender, scripts: string[] = [], sectionPath: string | null = null): string => {
    const context = contextFor(path, sectionPath);
    const rendered = render(context);
    const showsCopy = copyScript && rendered.body.toString().includes("data-copy") ? [copyScript] : [];
    return renderDocument(context, head, rendered, { theme: nameOf(theme, input), stylesheets, ...scriptsFor(rendered, [...scripts, ...showsCopy]), visitorScript, navigation: single?.path === path ? single.navigation : undefined });
  };
  const page: PageWriter = (path, make, { madeFrom, texts = [], forms = false, scripts = [], sectionPath = null, noindex = false, window }) => {
    windows.set(path, window ?? { ids: [] });
    const draw = () => {
      const { head, render } = make();
      return document(path, head, render, scripts, sectionPath);
    };
    files.set(path, { contentType: HTML_TYPE, ...(forms ? { forms: true } : {}), ...analyticsFlags, ...(noindex ? { noindex } : {}), madeFrom: () => [sectionPath ?? "", scripts.join(" "), ...madeFrom()].join("\n"), texts, draw });
  };
  const standalone = await sitePages(input, base, page, single?.path ?? null, single);
  const notFound: PlannedFile = { contentType: HTML_TYPE, ...analyticsFlags, madeFrom: () => "", texts: [], draw: () => document("/404", { title: `Not found · ${site.title}`, description: site.tagline, path: "/404", noindex: true }, theme.notFound) };
  if (single) return { files, notFound, redirects: new Map(), shared: "", texts: base.texts, windows, collections, design };
  if (site.search) {
    const settings = input.settings.reading.search ?? DEFAULT_SETTINGS.reading.search;
    const { formatDate } = contextFor(SEARCH_PATH);
    files.set(SEARCH_INDEX_PATH, piecedFile(base, "search", "application/json; charset=utf-8", searchIndexFile(standalone, base.sections, settings, formatDate), JSON.stringify([base.sections.map(({ path, name, type }) => [path, name, type]), site.dateFormat, site.timeZone])));
  }

  const everyTime = (contentType: string, draw: () => string): PlannedFile => ({ contentType, madeFrom: null, texts: [], draw });
  const plain = "text/plain; charset=utf-8";
  feedFiles(base, input.builtAt);
  const indexed = [...files].filter(([, file]) => file.contentType === HTML_TYPE && !file.noindex).map(([path]) => path);
  files.set("/sitemap.xml", everyTime("application/xml; charset=utf-8", () => sitemapXml(site, indexed, base.entries)));
  files.set("/robots.txt", everyTime(plain, () => robotsTxt(site, input.settings.seo)));
  // Settings saved before the switch existed have no llmsTxt, and the files were published then.
  if (input.settings.seo.llmsTxt !== false) {
    files.set("/llms.txt", everyTime(plain, () => llmsIndex(site, input.settings.seo.llmsSummary, standalone)));
    files.set("/llms-full.txt", piecedFile(base, "llms", plain, llmsFull(site, standalone), (entry) => JSON.stringify([site.origin, entry.author || site.ownerName || site.title])));
  }
  const security = securityTxt(site, input.settings.general.contactEmail, input.builtAt);
  // It names a day a year ahead, so it is written again in a new month and not with every build.
  if (security) files.set("/.well-known/security.txt", { contentType: plain, madeFrom: () => input.builtAt.slice(0, "2026-12".length) + input.settings.general.contactEmail, texts: [], draw: () => security });

  return { files, windows, collections, design, notFound, redirects: resolveRedirects(input, standalone, files), shared: sharedParts(input, base, [visitorScript, shareScript, searchScript, copyScript, ...themeScripts]), texts: base.texts };
}

/** PlannedSite.shared. The site's tags are left out: EntryTexts notes the pages that list them. */
function sharedParts(input: BuildInput, base: RenderBase, scripts: readonly (string | undefined)[]): string {
  const { tags: _tags, ...site } = base.site;
  const { reading, integrations, email, general } = input.settings;
  const forms = [reading.comments, reading.sharing, integrations?.checks, integrations?.aiProvider, input.turnstileSiteKey, email?.contactForm, general.contactEmail];
  return JSON.stringify([nameOf(base.theme, input), site, base.defaults, base.stylesheets, [...base.assetUrls], scripts, forms, new Date().getUTCFullYear()]);
}

/** A file with a part for each entry. `about` is what a part is made from besides its entry. */
function piecedFile(base: RenderBase, kind: string, contentType: string, file: PiecedFile, about: string | ((entry: PublishedEntry) => string)): PlannedFile {
  const parts = file.pieces.map(({ entry, draw }): PlannedPiece => ({ publicationId: base.copyOf(entry), madeFrom: `${typeof about === "string" ? about : about(entry)}\n${base.refOf(entry)}`, draw }));
  const { before, between, after } = file;
  return { contentType, madeFrom: () => [before, between, after, ...parts.map((part) => part.madeFrom)].join("\n"), texts: [], pieces: { kind, before, between, after, parts }, draw: () => wholeText(file) };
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
async function kakuPageAssets(files: Files): Promise<{ contents: string; imageFrames: string }> {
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
  const feedFile = (contentType: string, listed: PublishedEntry[], about: unknown, draw: () => string): PlannedFile => ({ contentType, madeFrom: () => [JSON.stringify(about), ...listed.map(base.refOf)].join("\n"), texts: site.reading.feedContent === "full" ? listed.map(base.copyOf) : [], draw });
  const atom = (path: string, listed: PublishedEntry[], feed: FeedInfo) => {
    const items = newest(listed);
    files.set(path, feedFile(ATOM_TYPE, items, feed, () => atomFeed(site, items, builtAt, feed)));
  };
  files.set("/feed.xml", feedFile(ATOM_TYPE, posts, "", () => atomFeed(site, posts, builtAt)));
  files.set(RSS_PATH, feedFile(RSS_TYPE, posts, "", () => rssFeed(site, posts, builtAt)));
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
    const [first] = paginate(latest.path, sectionEntries(latest, entries), perPage);
    if (base.single) {
      first!.list.total = latest.total;
      const pages = Math.max(1, Math.ceil(latest.total / perPage));
      Object.assign(first!.list.pagination, { pages, next: pages > 1 ? `${latest.path}/page/2` : null });
    }
    const list: ListData = { ...first!.list, entries: withLayoutCovers(theme, latest, first!.list.entries), pinnedFirst: true };
    page("/", () => ({ head, render: (context) => theme.section(context, latest, list) }), { madeFrom: () => listMadeFrom(base, list, latest), forms: Boolean(site.newsletter), sectionPath: latest.path });
    return;
  }
  if (staticHome) {
    const { entry, view, scripts } = staticHome;
    const make = () => {
      const { head: own, render } = view.page();
      return { head: staticHomeHead(base, entry, own), render };
    };
    page("/", make, { window: { ids: [], editableId: entry.id }, madeFrom: view.madeFrom, texts: [base.copyOf(entry)], forms: view.forms, scripts });
    return;
  }
  // A static page that is no longer published falls back to the blocks rather than an empty home.
  const blocks = homeBlocks(input, theme, sections, entries, input.settings.reading.home);
  const listed = (block: NotesHomeBlockData): PublishedEntry[] => (block.kind === "intro" ? [] : block.kind === "page" ? [block.entry] : block.entries);
  const about = (block: NotesHomeBlockData) => [block.kind, block.kind === "intro" ? block.text : "section" in block ? block.section : "", listed(block).length];
  const notesTotal = base.single?.facts.notes ?? notesOf(entries).length;
  page("/", () => ({ head, render: (context) => drawHome(theme, context, blocks, notesTotal) }), { madeFrom: () => [JSON.stringify([notesTotal, blocks.map(about)]), ...blocks.flatMap(listed).map(base.refOf)], forms: Boolean(site.newsletter) });
}

function listWindow(list: ListData, mainSection?: string | null): PageWindow {
  return { ids: list.entries.map((e) => e.id), list: { total: list.total, pagination: list.pagination }, mainSection };
}

/** Page membership and ordering were fixed by the publisher, including deep archive pages. */
function listPages(base: RenderBase, path: string, entries: PublishedEntry[], perPage: number) {
  const single = base.single;
  if (!single?.window.list) return paginate(path, entries, perPage);
  const page = single.window.list.pagination.page;
  if ((page === 1 ? path : `${path}/page/${page}`) !== single.path) return [];
  return [{ path: single.path, list: { ...single.window.list, entries: base.entries } }];
}

interface PageOptions {
  window?: PageWindow;
  /** What the page is made from besides PlannedSite.shared, its address and what EntryTexts notes. */
  madeFrom: () => string[];
  /** The published copies whose texts it shows. */
  texts?: string[];
  forms?: boolean;
  scripts?: string[];
  sectionPath?: string | null;
  noindex?: boolean;
}

/** Writes one page of a render: its address, then its head and the theme's drawing, made when the page is drawn. */
type PageWriter = (path: string, make: () => { head: HeadInfo; render: PageRender }, options: PageOptions) => void;

/**
 * The notes list at /notes and its later pages, pinned notes first. Notes are used only when the owner
 * writes them, like posts and projects: with none published there is no /notes page. The address checks
 * keep entries, sections and redirects off /notes, but a section or page saved there before keeps it.
 */
function notesPages(base: RenderBase, page: PageWriter, isOnlyMarked: (path: string) => boolean): void {
  const { files, site, theme, entries, defaults } = base;
  const notes = notesOf(entries);
  if (files.has(NOTES_PATH) || notes.length === 0) return;
  const section = notesSection(base.single?.facts.notes ?? notes.length);
  // The notes feed is written only when there are notes (feedFiles), so an empty list links none.
  const feeds = notes.length > 0 ? [{ title: `Notes · ${site.title}`, href: section.feedPath }] : [];
  for (const { path, list } of listPages(base, NOTES_PATH, notes, site.reading.postsPerPage)) {
    if (isOnlyMarked(path)) continue;
    const head = listHead(site, section.name, path, [{ name: site.title, path: "/" }, { name: section.name, path: NOTES_PATH }], defaults, "", feeds);
    const ordered: ListData = { ...list, pinnedFirst: true };
    page(path, () => ({ head, render: (context) => (theme.notes ? theme.notes.list(context, ordered) : theme.section(context, section, ordered)) }), { window: listWindow(ordered), madeFrom: () => listMadeFrom(base, ordered, section), sectionPath: NOTES_PATH });
  }
}

/**
 * Every HTML page of the site, handed to `page`: home, each entry with a page of its own, section
 * and tag lists with their later pages, and the generated privacy policy. A preview asks for one page:
 * only that one is worked out, with its comment form closed and no scripts, and the others are marked as
 * there, because the privacy policy and the notes list look at which addresses are taken. Returns the
 * entries with a page of their own.
 */
async function sitePages(input: BuildInput, base: RenderBase, page: PageWriter, asked: string | null = null, single?: SinglePage): Promise<PublishedEntry[]> {
  const { files, site, theme, entries, sections, defaults } = base;
  const preview = asked !== null && (!single || single.preview);
  /** Marks a page the preview did not ask for, and says that it needs no work. */
  const isOnlyMarked = (path: string): boolean => asked !== null && path !== asked && Boolean(files.set(path, MARKED));

  // A project whose "own page" switch is off appears only in collection lists: it gets no page of
  // its own, so no sitemap, llms or redirect entry points at its address either.
  const standalone = entries.filter(hasOwnPage);
  const commentsByEntry = groupComments(input.comments ?? []);
  const scriptPaths = new Map<string, Promise<string>>();
  const scriptOf = (name: string, script: string): Promise<string> => {
    const path = scriptPaths.get(name) ?? hashedAsset(files, name, script, SCRIPT_TYPE);
    scriptPaths.set(name, path);
    return path;
  };
  const viewScripts = async (view: EntryView): Promise<string[]> => (preview ? [] : [
    ...(view.showsComments ? [await scriptOf("relative-time.js", RELATIVE_TIME_SCRIPT)] : []),
    ...(view.forms ? [await scriptOf("form-draft.js", FORM_DRAFT_SCRIPT)] : []),
  ]);
  const homeEntry = staticHomeEntry(input, entries);
  const formUse = preview ? "drawn" : "open";
  if (!isOnlyMarked("/")) {
    const homeView = homeEntry ? entryView(input, base, homeEntry, commentsByEntry.get(homeEntry.id) ?? [], formUse) : null;
    homePage(input, base, page, homeEntry && homeView ? { entry: homeEntry, view: homeView, scripts: await viewScripts(homeView) } : null);
  }
  for (const entry of standalone) {
    if (isOnlyMarked(entry.path)) continue;
    const view = entryView(input, base, entry, commentsByEntry.get(entry.id) ?? [], formUse);
    // The page chosen as the home page keeps its own address, with the home page as its canonical one.
    const make = () => {
      const made = view.page();
      return entry.id === homeEntry?.id ? { ...made, head: { ...made.head, path: "/" } } : made;
    };
    // Themes put the newsletter form at the end of every post.
    const { older, newer, position } = relatedTo(entry, base);
    const window: PageWindow = { ...(entry.type === "post" || entry.type === "page" ? { editableId: entry.id } : {}), ids: [entry.id, ...(newer ? [newer.id] : []), ...(older ? [older.id] : [])], position, section: entry.type === "post" ? entry.section ?? undefined : undefined };
    page(entry.path, make, { window, madeFrom: () => [String(entry.id === homeEntry?.id), ...view.madeFrom()], texts: [base.copyOf(entry)], forms: view.forms || (Boolean(site.newsletter) && entry.type === "post"), scripts: await viewScripts(view), sectionPath: listPathOf(entry, sections) });
  }
  for (const section of sections) {
    const perPage = input.settings.reading.sections.find((candidate) => candidate.path === section.path)?.perPage ?? site.reading.postsPerPage;
    for (const { path, list } of listPages(base, section.path, sectionEntries(section, entries), perPage)) {
      if (isOnlyMarked(path)) continue;
      const feeds = [{ title: `${section.name} · ${site.title}`, href: section.feedPath }];
      const ordered: ListData = { ...list, entries: withLayoutCovers(theme, section, list.entries), pinnedFirst: section.type === "post" };
      page(path, () => ({ head: listHead(site, section.name, path, [{ name: site.title, path: "/" }, { name: section.name, path: section.path }], defaults, section.sectionDescription, feeds), render: (context) => theme.section(context, section, ordered) }), { window: listWindow(ordered), madeFrom: () => listMadeFrom(base, ordered, section) });
    }
  }
  notesPages(base, page, isOnlyMarked);
  for (const { term, entries } of tagGroups(base.entries)) {
    const tagged = entries.sort(newestFirst);
    const sectionPath = single?.window.mainSection !== undefined ? single.window.mainSection : mainSectionOf(tagged);
    const feeds = term.feedPath ? [{ title: `Tagged ${term.name} · ${site.title}`, href: term.feedPath }] : [];
    for (const { path, list } of listPages(base, term.path ?? tagPath(term.slug), tagged, site.reading.postsPerPage)) {
      if (isOnlyMarked(path)) continue;
      page(path, () => ({ head: listHead(site, `Tagged ${term.name}`, path, [{ name: site.title, path: "/" }, { name: term.name, path: term.path ?? path }], defaults, "", feeds), render: (context) => theme.tag(context, term, list) }), { window: listWindow(list, sectionPath), madeFrom: () => listMadeFrom(base, list, term), sectionPath });
    }
  }
  for (const { author, entries } of authorGroups(base.entries)) {
    const written = entries.sort(newestFirst);
    const sectionPath = single?.window.mainSection !== undefined ? single.window.mainSection : mainSectionOf(written);
    for (const { path, list } of listPages(base, author.path, written, site.reading.postsPerPage)) {
      if (isOnlyMarked(path)) continue;
      page(path, () => ({ head: listHead(site, author.name, path, [{ name: site.title, path: "/" }, { name: author.name, path: author.path }], defaults, author.bio), render: drawAuthorPage(base, author, sectionPath, list) }), { window: listWindow(list, sectionPath), madeFrom: () => listMadeFrom(base, list, author), sectionPath });
    }
  }

  // A page, post or section the owner already has at /privacy stays: generated text never replaces it.
  if (site.privacyPath && !files.has(site.privacyPath) && !isOnlyMarked(site.privacyPath)) {
    const policy = policyPage(input, base, single?.facts.contact ?? files.has(CONTACT_PAGE_PATH));
    page(site.privacyPath, policy.make, { madeFrom: policy.madeFrom });
  }
  // An entry published at /search before the address was reserved keeps it, and the site has no search page.
  if (site.search && !files.has(SEARCH_PATH) && !isOnlyMarked(SEARCH_PATH)) {
    const recent = recentForSearch(base);
    page(SEARCH_PATH, () => searchShell(base, recent, input.builtAt), { window: { ids: recent?.entries.map((e) => e.id) ?? [] }, madeFrom: () => [JSON.stringify(recent?.section ?? null), ...(recent?.entries ?? []).map(base.refOf)], noindex: true });
  }
  return standalone;
}

/** Stands for a page a preview did not ask for. */
const MARKED: PlannedFile = { contentType: HTML_TYPE, madeFrom: null, texts: [], draw: () => "" };

/** A build input whose entries' texts are read when a page needs them (readPreviewInput). */
export interface PreviewSource {
  input: BuildInput;
  /** Reads the texts asked for since the last call. Answers false when none were. */
  readMissing(): Promise<boolean>;
  /** How many entries' texts were read. */
  textsRead(): number;
}

/**
 * Draws a preview page from a source that has no texts at first. Drawing finds out which texts the page shows; it is
 * drawn again with those until it asks for no more, so the templates decide and nothing here lists what they use.
 */
export async function drawPreview<T>(source: PreviewSource, draw: (input: BuildInput) => Promise<T>): Promise<T> {
  for (;;) {
    const drawn = await draw(source.input);
    if (!(await source.readMissing())) return drawn;
  }
}

/**
 * The theme preview: the page at `path` (or the theme's not-found page) drawn from a build input,
 * through the same page code as renderSite, with the preview's stylesheets under `stylesheetPrefix`.
 * It counts no visit, and its forms are drawn but cannot send (THEME_PREVIEW_HEADERS).
 */
export async function renderPagePreview(input: BuildInput, path: string, stylesheetPrefix: string, loadAsset: AssetLoader = noAssets, single?: SinglePage): Promise<{ body: string; found: boolean }> {
  const base = await renderBase(input, { kind: "preview", prefix: stylesheetPrefix, loadAsset }, single);
  const draw = (pagePath: string, head: HeadInfo, render: PageRender, sectionPath: string | null = null) => {
    const context = withoutVisitorServices(base.contextFor(pagePath, sectionPath), "drawn");
    // No structured data: the page is never indexed, and the sandboxed frame logs each data block as a blocked script.
    return renderDocument(context, { ...head, noindex: true, jsonLd: [] }, render(context), { theme: nameOf(base.theme, input), stylesheets: base.stylesheets });
  };
  let body: string | null = null;
  await sitePages(input, base, (pagePath, make, options) => {
    base.files.set(pagePath, MARKED);
    const { head, render } = make();
    body = draw(pagePath, head, render, options.sectionPath ?? null);
  }, path, single);
  if (body !== null) return { body, found: true };
  return { body: draw("/404", { title: `Not found · ${base.site.title}`, description: base.site.tagline, path: "/404", noindex: true }, (context) => base.theme.notFound(context)), found: false };
}

/**
 * The draft preview: one entry's page drawn from a build input with `working` in place of that
 * entry's published copy, or added when it has none. It uses the same theme, settings and page code
 * as renderSite; its stylesheet links point under `stylesheetPrefix`, where previewStylesheets
 * answers them, so they never depend on what the live site version stored.
 */
export async function renderEntryPreview(input: BuildInput, working: PublicationData & { publicationId: string }, stylesheetPrefix: string, loadAsset: AssetLoader = noAssets, headScripts: string[] = [], editing = false): Promise<RenderedFile> {
  const substituted: BuildInput = { ...input, entries: [...input.entries.filter((publication) => publication.entryId !== working.entryId), working] };
  const base = await renderBase(substituted, { kind: "preview", prefix: stylesheetPrefix, loadAsset, view: working.type });
  const entry = base.entries.find((candidate) => candidate.id === working.entryId);
  if (!entry) throw new Error("The previewed entry is missing from its own build input.");
  const view = entryView(substituted, base, entry, (substituted.comments ?? []).filter((comment) => comment.entryId === entry.id), "none");
  const context = withoutVisitorServices(base.contextFor(entry.path, listPathOf(entry, base.sections)), "none");
  const { head, render } = view.page();
  // Only the inert writing frame receives these markers. The parent owns the
  // actual text fields, editor state and history across both views.
  if (editing) {
    Object.defineProperties(entry, {
      title: { value: "KakuTitleSlot", enumerable: true },
      subtitle: { value: "KakuSubtitleSlot", enumerable: true },
      excerpt: { value: "", enumerable: true },
      html: { value: raw('<div data-writing-body><p>Write</p></div>'), enumerable: true },
    });
  }
  return { body: renderDocument(context, head, render(context), { theme: nameOf(base.theme, input), stylesheets: base.stylesheets, headScripts }), contentType: HTML_TYPE };
}

/**
 * Old addresses point at their entry's current address. A redirect is dropped when its entry is not
 * published, when it would point at itself, or when the old address is reserved or now a page.
 */
function resolveRedirects(input: BuildInput, entries: PublishedEntry[], files: ReadonlyMap<string, unknown>): RenderedSite["redirects"] {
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

