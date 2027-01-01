// The plain data each template reads, one function per page kind, built from the render data every
// theme receives (src/render/types.ts). Templates have no expressions, so anything a theme would
// otherwise compute (years for a list, a project's status label, which layout is in use, the
// footer's copyright line) is worked out here once. Every field is listed, with an example, in the
// theme reference (./reference.ts writes themes/minimal/REFERENCE.txt from ./schema.ts), and a test
// checks that what these functions return matches that schema.

import { safeUrl, type SafeHtml } from "../lib/html";
import { entryLink } from "../render/entry-fields";
import { themeOptionValues } from "../render/theme-options";
import { yearOf } from "../../themes/shared/dates";
import { nameInSentence } from "../../themes/shared/labels";
import { besideTallPhotos } from "../../themes/shared/photo-rows";
import { privacyLinks } from "../../themes/shared/privacy";
import { CONTACT_PAGE_PATH } from "../render/comments";
import type { AuthorProfile, HomeBlockData, ListData, MediaRef, MenuLink, NotesHomeBlockData, PageContext, PublishedEntry, RelatedEntries, SearchShellData, SectionInfo, TermRef, ThemeManifest } from "../render/types";
import { ownValue } from "../lib/own";

export interface TemplateImage {
  url: string;
  alt: string;
  width: number | null;
  height: number | null;
  /** True when both width and height are known, so a template can write both or neither. */
  hasSize: boolean;
  srcset: string;
}

export interface TemplateLink {
  label: string;
  url: string;
}

export interface TemplateMenuItem extends TemplateLink {
  /** "page" for the page being shown, "true" for the list it belongs to, else empty. */
  ariaCurrent: "page" | "true" | "";
}

export interface TemplateHeaderLink extends TemplateMenuItem {
  hasChildren: boolean;
  children: TemplateMenuItem[];
}

export interface TemplateSocialLink extends TemplateLink {
  network: string;
}

export interface TemplateProject {
  line: string;
  group: string;
  status: string;
  /** The status only when the owner set a known one; empty otherwise, for themes that leave it out. */
  knownStatus: string;
  links: TemplateLink[];
  ownPage: boolean;
  /** The project's own page when it has one, else its section's list. */
  url: string;
  /** The projects list it belongs to, for the project page's link back (MinimalProjectPortfolio); null when no section lists projects. */
  list: TemplateLink | null;
  year: string;
  kind: string;
  /** "Furniture, 2026": kind and year as a card shows them. */
  kindYear: string;
  client: string;
  role: string;
  hasDetails: boolean;
  photos: number;
  gallery: SafeHtml;
}

export interface TemplateAuthor {
  name: string;
  url: string;
  photo: TemplateImage | null;
  bio: string;
  website: TemplateLink | null;
  social: TemplateSocialLink[];
}

export interface TemplateEntry {
  title: string;
  subtitle: string;
  url: string;
  excerpt: string;
  html: SafeHtml;
  /** The body with each tall photo that follows a quote wrapped with it in <div class="beside">. */
  htmlPhotoBesideQuote: SafeHtml;
  /** The body with each tall photo that follows a plain paragraph wrapped with it in <div class="beside">. */
  htmlPhotoBesideText: SafeHtml;
  cover: TemplateImage | null;
  coverFull: boolean;
  coverInline: boolean;
  coverCaption: string;
  pageWidth: PublishedEntry["pageWidth"];
  publishedAt: string;
  updatedAt: string;
  /** True when it was updated on a later day than it was published. */
  updatedLater: boolean;
  author: string;
  readingMinutes: number;
  tags: TemplateLink[];
  category: { name: string } | null;
  isPost: boolean;
  isPage: boolean;
  isProject: boolean;
  isNote: boolean;
  isPhotoPost: boolean;
  photoCount: number;
  pinned: boolean;
  authorProfile: (TemplateAuthor & { showBox: boolean }) | null;
  contents: { id: string; text: string }[];
  project: TemplateProject | null;
  /** Its place in the list it is shown in, as two digits from 01 on each page; empty outside a list. */
  listNumber: string;
  /** The list the entry is listed in, for a link back to it; empty for pages. */
  sectionLink: (TemplateLink & { nameInSentence: string }) | null;
}

export interface TemplateSection {
  name: string;
  nameInSentence: string;
  url: string;
  description: string;
  isPosts: boolean;
  isProjects: boolean;
  layout: string;
  total: number;
  feedUrl: string;
  uses: Record<string, boolean>;
  showCovers: boolean;
  showExcerpts: boolean;
  showDates: boolean;
}

export interface TemplateList {
  entries: TemplateEntry[];
  pinned: TemplateEntry[];
  years: { year: string; entries: TemplateEntry[] }[];
  groups: { name: string; number: number; entries: TemplateEntry[] }[];
  total: number;
  pagination: { page: number; pages: number; paged: boolean; newer: string | null; older: string | null };
}

export interface CommonData {
  site: {
    title: string;
    tagline: string;
    language: string;
    ownerName: string;
    displayName: string;
    initials: string;
    icon: TemplateImage | null;
    social: TemplateSocialLink[];
    feedUrl: string;
    privacyLink: TemplateLink | null;
    footerText: string;
    year: number;
    showCredit: boolean;
    showReadingTime: boolean;
    tags: (TemplateLink & { count: number; ariaCurrent: "page" | "" })[];
  };
  menus: {
    header: TemplateHeaderLink[];
    footer: TemplateMenuItem[];
    headerShown: boolean;
    footerIsMain: boolean;
    /** The footer menu's links to the site's own pages that the header menu leaves out, such as a contact page. */
    footerOnly: TemplateMenuItem[];
    /** The contact page's link among footerOnly, or null. */
    footerContact: TemplateMenuItem | null;
  };
  options: Record<string, string | boolean>;
  /** menuNumber: the page's place in the menus as two digits, for a numbered heading; empty when no menu links it. */
  page: { path: string; menuNumber: string };
}

/**
 * A home block's latest entries, with the cuts a front page commonly makes: one lead story and the
 * rest, or a row of three and the rest. Templates have no expressions, so the cuts are made here.
 */
export interface HomeLatest {
  section: TemplateSection;
  entries: TemplateEntry[];
  pinned: TemplateEntry[];
  years: TemplateList["years"];
  first: TemplateEntry | null;
  afterFirst: TemplateEntry[];
  firstThree: TemplateEntry[];
  afterThree: TemplateEntry[];
  /** True on the first latest block that has entries: the one a theme may open the page with. */
  isLead: boolean;
  /** True when every entry shown is photos alone, so a theme can call the section a gallery. */
  onlyPhotos: boolean;
  /** True when this block's one entry is the intro's story (TemplateIntro.story), so a theme can leave the block out. */
  besideIntro: boolean;
}

/** The intro's paragraphs, and the one that is a quotation, for a theme that sets it apart. */
export interface TemplateIntro {
  /** The one entry of the next block when it is a latest block other than the lead showing one entry. */
  story: TemplateEntry | null;
  paragraphs: string[];
  quote: { text: string; by: string } | null;
  /** The paragraphs other than the quotation. */
  rest: string[];
}

export interface HomeData extends CommonData {
  home: {
    hasIntro: boolean;
    /** The lead block (see HomeLatest.isLead), or null when no latest block has entries. */
    lead: HomeLatest | null;
    /** The tags of the posts the latest blocks show, each once, in the order they first appear. */
    tags: TemplateLink[];
    blocks: {
      number: number;
      /** Its place among the blocks other than the intro, as two digits; empty on the intro. */
      sectionNumber: string;
      intro: TemplateIntro | null;
      latest: HomeLatest | null;
      projects: { section: TemplateSection; entries: TemplateEntry[] } | null;
      page: { entry: TemplateEntry } | null;
      notes: { entries: TemplateEntry[]; url: string } | null;
    }[];
  };
}

export interface EntryData extends CommonData {
  entry: TemplateEntry;
  /** number: a project's place in its list as two digits; empty for posts and pages. */
  related: { older: TemplateEntry | null; newer: TemplateEntry | null; latest: TemplateEntry[]; number: string };
  comments: { count: number; open: boolean } | null;
  share: { underTitle: boolean; belowPost: boolean } | null;
  support: { url: string; buttonText: string; provider: string } | null;
  contactForm: boolean;
  policyPage: boolean;
}

export interface ListPageData extends CommonData {
  section: TemplateSection;
  list: TemplateList;
}

export interface TagData extends CommonData {
  tag: { name: string; url: string; count: number };
  list: TemplateList;
}

export interface AuthorData extends CommonData {
  author: TemplateAuthor;
  list: TemplateList;
}

export interface SearchData extends CommonData {
  search: { results: SafeHtml; recent: { section: TemplateSection; entries: TemplateEntry[] } | null };
}

export interface NotFoundData extends CommonData {
  notFound: { sections: (TemplateLink & { nameInSentence: string })[] };
}

/** A paragraph that is one quotation, with whatever follows its dash as the person quoted. */
const QUOTATION = /^(["“«„][^"”»]+["”»])(?:\s*[-–—]\s*(.+))?$/s;

/** Two digits for a place in a list or menu, as numbered headings write it: 01, 02, … 12. */
const twoDigits = (position: number): string => String(position).padStart(2, "0");

/** The home page lists at most this many tags in home.tags. */
const HOME_TAGS = 12;

const STATUS_LABELS: Record<string, string> = { active: "Active", paused: "Paused", archived: "Archived" };

const asText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const safePath = (path: string): string => safeUrl(path) ?? "/";

export const imageData = (media: MediaRef | null): TemplateImage | null =>
  media ? { url: media.url, alt: media.alt, width: media.width, height: media.height, hasSize: Boolean(media.width && media.height), srcset: media.srcset } : null;

/** The section that lists a project: its own section, else the site's projects section. */
function listLinkOf(entry: PublishedEntry, sections: PageContext["site"]["reading"]["sections"]): TemplateLink | null {
  const section = sections.find((candidate) => candidate.path === entry.section) ?? sections.find((candidate) => candidate.type === "project");
  return section ? { label: section.name, url: safePath(section.path) } : null;
}

/** A project's card fields as the admin stores them (fields.line, group, status, links, ownPage). */
function projectData(entry: PublishedEntry, sectionUrl: string, sections: PageContext["site"]["reading"]["sections"], shows: ListSwitches): TemplateProject {
  const { fields } = entry;
  const links = Array.isArray(fields.links)
    ? fields.links.flatMap((link: unknown) => {
        const { label, url } = (link ?? {}) as { label?: unknown; url?: unknown };
        const safe = safeUrl(asText(url));
        return safe && asText(label) ? [{ label: asText(label), url: safe }] : [];
      })
    : [];
  const ownPage = fields.ownPage === true;
  const [year, kind, client, role] = [fields.year, fields.kind, fields.client, fields.role].map(asText) as [string, string, string, string];
  const gallery = fields.gallery as { images?: unknown } | undefined;
  const photos = entry.gallery.toString() && Array.isArray(gallery?.images) ? gallery.images.length : 0;
  // For projects, the third switch is Status: a project has no date in a list.
  const knownStatus = shows.showDates ? (ownValue(STATUS_LABELS, asText(fields.status)) ?? "") : "";
  return {
    line: shows.showExcerpts ? asText(fields.line) || asText(fields.oneLine) : "",
    group: asText(fields.group),
    status: shows.showDates ? knownStatus || "Active" : "",
    knownStatus,
    links,
    ownPage,
    url: ownPage ? safePath(entry.path) : sectionUrl,
    list: listLinkOf(entry, sections),
    year,
    kind,
    kindYear: [kind, year].filter(Boolean).join(", "),
    client,
    role,
    hasDetails: Boolean(year || kind || client || role),
    photos,
    gallery: entry.gallery,
  };
}

/** The website's address as a link's text: no scheme, no www. and no trailing slash, as the author box mock writes it. */
const websiteLabel = (address: string): string => address.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");

export function authorData(profile: AuthorProfile): TemplateAuthor {
  const website = profile.website ? safeUrl(profile.website) : null;
  return {
    name: profile.name,
    url: safePath(profile.path),
    photo: imageData(profile.photo),
    bio: profile.bio,
    website: website ? { label: websiteLabel(website), url: website } : null,
    social: profile.social.map((link) => ({ label: link.label, url: link.url, network: link.network })),
  };
}

/**
 * What a section's list leaves out of its entries: the switches under Appearance › Layouts. They are
 * applied here rather than in each theme, so a switch works the same in every theme.
 */
type ListSwitches = Pick<SectionInfo, "showCovers" | "showExcerpts" | "showDates">;

const ALL_SHOWN: ListSwitches = { showCovers: true, showExcerpts: true, showDates: true };

/**
 * One entry as templates see it. In a section's list, `cover`, `excerpt`, `publishedAt` and a
 * project's `line` and `status` are empty when the section hides them, so a template asks one
 * question: is there one to show.
 */
export function entryData(context: PageContext, entry: PublishedEntry, options: { sectionUrl?: string; shows?: ListSwitches; place?: number } = {}): TemplateEntry {
  const shows = options.shows ?? ALL_SHOWN;
  const cover = shows.showCovers ? imageData(entry.cover) : null;
  const shownStyle = cover ? entry.coverStyle : "none";
  const term = (tag: TermRef) => (tag.path ? [{ label: tag.name, url: safePath(tag.path) }] : []);
  return {
    title: entry.title,
    subtitle: entry.subtitle,
    url: safePath(entryLink(entry)),
    excerpt: shows.showExcerpts ? entry.excerpt : "",
    // Worked out only when a template writes them: most entries on a page show their title and no text.
    get html() { return entry.html; },
    get htmlPhotoBesideQuote() { return besideTallPhotos(entry.html, "quote"); },
    get htmlPhotoBesideText() { return besideTallPhotos(entry.html, "paragraph"); },
    cover,
    coverFull: shownStyle === "full",
    coverInline: shownStyle === "inline",
    coverCaption: entry.coverCaption,
    pageWidth: entry.pageWidth,
    publishedAt: shows.showDates ? entry.publishedAt : "",
    updatedAt: entry.updatedAt,
    updatedLater: entry.updatedAt.slice(0, 10) > entry.publishedAt.slice(0, 10),
    author: entry.author || context.site.ownerName || context.site.title,
    get readingMinutes() { return entry.readingMinutes; },
    tags: entry.tags.flatMap(term),
    category: entry.category ? { name: entry.category.name } : null,
    isPost: entry.type === "post",
    isPage: entry.type === "page",
    isProject: entry.type === "project",
    isNote: entry.type === "note",
    isPhotoPost: entry.format === "photo",
    get photoCount() { return entry.photoCount; },
    pinned: entry.pinned,
    authorProfile: entry.authorProfile ? { ...authorData(entry.authorProfile), showBox: entry.authorProfile.showBox } : null,
    get contents() { return entry.contents.map(({ id, text }) => ({ id, text })); },
    project: entry.type === "project" ? projectData(entry, options.sectionUrl ?? safePath(entry.section ?? "/"), context.site.reading.sections, shows) : null,
    listNumber: options.place ? twoDigits(options.place) : "",
    sectionLink: sectionLinkOf(context, entry),
  };
}

function sectionLinkOf(context: PageContext, entry: PublishedEntry): TemplateEntry["sectionLink"] {
  const sections = context.site.reading.sections;
  // A project with no section of its own belongs to the first projects section, where it is listed.
  const section = (entry.section ? sections.find((candidate) => candidate.path === entry.section) : undefined) ?? (entry.type === "project" ? sections.find((candidate) => candidate.type === "project") : undefined);
  return section ? { label: section.name, url: safePath(section.path), nameInSentence: nameInSentence(section.name) } : null;
}

/** One or two letters from the site title, for a theme's round site mark. */
function initials(title: string): string {
  return title
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toUpperCase();
}

/** A menu with links that fail safeUrl dropped. */
function menuItems(links: readonly MenuLink[]): TemplateMenuItem[] {
  return links.flatMap((link) => {
    const url = safeUrl(link.url);
    return url ? [{ label: link.label, url, ariaCurrent: link.current === "page" ? "page" : link.current === "section" ? "true" : "" }] : [];
  });
}

/** The header menu holds one level of sub-items, each dropped like its parent when its address is not safe. */
function headerLinks(links: readonly MenuLink[]): TemplateHeaderLink[] {
  return links.flatMap((link) => {
    const [item] = menuItems([link]);
    if (!item) return [];
    const children = menuItems(link.children);
    return [{ ...item, hasChildren: children.length > 0, children }];
  });
}

/** The site's tags in alphabetical order, as MinimalTagCounts lists them, with the page's own tag marked. */
function tagLinks(tags: readonly TermRef[], path: string): CommonData["site"]["tags"] {
  return tags
    .flatMap((tag) => (tag.path ? [{ label: tag.name, url: safePath(tag.path), count: tag.count ?? 0, ariaCurrent: (tag.path === path || path.startsWith(`${tag.path}/page/`) ? "page" : "") as "page" | "" }] : []))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Footer links to the site's own pages (a path with no file extension) that the header menu does not have. */
const footerOnlyLinks = (menus: PageContext["site"]["menus"]): MenuLink[] => menus.footer.filter((link) => link.url.startsWith("/") && !link.url.includes(".") && !menus.header.some((other) => other.url === link.url));

/** `path`'s place among the header menu's links, then the footer-only links; empty when neither links it. */
function menuNumber(menus: PageContext["site"]["menus"], path: string): string {
  const index = [...menus.header, ...footerOnlyLinks(menus)].findIndex((link) => link.url === path);
  return index < 0 ? "" : twoDigits(index + 1);
}

/** `ownPath` is the page's own address in the menus: a list's first page for every page of the list. */
export function commonData(context: PageContext, manifest: ThemeManifest, ownPath: string = context.path): CommonData {
  const { site } = context;
  const header = headerLinks(site.menus.header);
  const footerOnly = menuItems(footerOnlyLinks(site.menus));
  const placementOff = site.appearance.menuPlacement === "off";
  return {
    site: {
      title: site.title,
      tagline: site.tagline,
      language: site.language,
      ownerName: site.ownerName,
      displayName: site.ownerName || site.title,
      initials: initials(site.title),
      icon: imageData(site.icon),
      social: site.appearance.showSocial ? site.social.map((link) => ({ label: link.label, url: link.url, network: link.network })) : [],
      feedUrl: "/feed.xml",
      privacyLink: privacyLinks(site)[0] ?? null,
      footerText: site.appearance.footerText,
      year: new Date().getUTCFullYear(),
      showCredit: site.appearance.showCredit,
      showReadingTime: site.reading.readingTime,
      // Read only when a template lists them, so a page without the list stays the same when a tag's total changes.
      get tags() { return tagLinks(site.tags, context.path); },
    },
    menus: {
      header,
      footer: menuItems(site.menus.footer),
      headerShown: !placementOff && header.length > 0,
      footerIsMain: placementOff || header.length === 0,
      footerOnly,
      footerContact: footerOnly.find((link) => link.url === CONTACT_PAGE_PATH) ?? null,
    },
    options: themeOptionValues(site.appearance.themeOptions, manifest.options),
    page: { path: context.path, menuNumber: menuNumber(site.menus, ownPath) },
  };
}

/** The layout a section uses in this theme: its own when the theme has it, else the theme's first. */
export function layoutOf(manifest: ThemeManifest, section: SectionInfo): ThemeManifest["layouts"][number] | undefined {
  return manifest.layouts.find((layout) => layout.id === section.layout) ?? manifest.layouts[0];
}

/**
 * One yes/no per layout and per layout choice the theme declares, so a template can test any of
 * them; the ones the section uses are true.
 */
function usesOf(manifest: ThemeManifest, layout: ThemeManifest["layouts"][number] | undefined, chosen: readonly [string, string | number][]): Record<string, boolean> {
  const uses: Record<string, boolean> = {};
  for (const each of manifest.layouts) {
    uses[each.id] = each === layout;
    for (const [name, values] of Object.entries(each.options ?? {})) for (const value of values) uses[`${name}-${value}`] ||= false;
  }
  for (const [name, value] of chosen) uses[`${name}-${value}`] = true;
  return uses;
}

export function sectionData(manifest: ThemeManifest, section: SectionInfo): TemplateSection {
  const layout = layoutOf(manifest, section);
  const declared = layout?.options ?? {};
  const chosen = Object.entries(section.layoutOptions).filter(([name, value]) => (Object.hasOwn(declared, name) ? declared[name] ?? [] : []).includes(value));
  return {
    name: section.name,
    nameInSentence: nameInSentence(section.name),
    url: safePath(section.path),
    description: section.sectionDescription,
    isPosts: section.type === "post",
    isProjects: section.type === "project",
    layout: layout?.id ?? section.layout,
    total: section.total,
    feedUrl: safePath(section.feedPath),
    uses: usesOf(manifest, layout, chosen),
    showCovers: section.showCovers,
    showExcerpts: section.showExcerpts,
    showDates: section.showDates,
  };
}

function byYear(context: PageContext, entries: readonly PublishedEntry[], mapped: readonly TemplateEntry[]): TemplateList["years"] {
  const years: TemplateList["years"] = [];
  entries.forEach((entry, index) => {
    const year = yearOf(context.site, entry.publishedAt);
    const item = mapped[index];
    if (!item) return;
    const last = years.at(-1);
    if (last && last.year === year) last.entries.push(item);
    else years.push({ year, entries: [item] });
  });
  return years;
}

/** Entries under the group names a projects list sorts them into, in their first order. */
function byGroup(mapped: readonly TemplateEntry[]): TemplateList["groups"] {
  const groups: TemplateList["groups"] = [];
  for (const entry of mapped) {
    const name = entry.project?.group ?? "";
    const existing = groups.find((group) => group.name === name);
    if (existing) existing.entries.push(entry);
    else groups.push({ name, number: groups.length, entries: [entry] });
  }
  return groups;
}

function listData(context: PageContext, list: ListData, options: { sectionUrl?: string; shows?: ListSwitches }): TemplateList {
  const entries = list.entries.map((entry, index) => entryData(context, entry, { ...options, place: index + 1 }));
  const { page, pages, previous, next } = list.pagination;
  // A list that leads with its pinned entries draws them as their own group before the years, as the
  // home page does (MinimalHomePinned); otherwise an older pinned post would break the years' order.
  const apart = (entry: { pinned: boolean }) => Boolean(list.pinnedFirst) && entry.pinned;
  const years = byYear(context, list.entries.filter((entry) => !apart(entry)), entries.filter((entry) => !apart(entry)));
  return { entries, pinned: entries.filter(apart), years, groups: byGroup(entries), total: list.total, pagination: { page, pages, paged: pages > 1, newer: previous, older: next } };
}

export function homeData(context: PageContext, manifest: ThemeManifest, blocks: readonly NotesHomeBlockData[]): HomeData {
  let sections = 0;
  const mapped = blocks.map((block, index): HomeData["home"]["blocks"][number] => {
    const empty = { number: index + 1, sectionNumber: block.kind === "intro" ? "" : twoDigits(++sections), intro: null, latest: null, projects: null, page: null, notes: null };
    switch (block.kind) {
      case "intro":
        return { ...empty, intro: introData(block.text) };
      case "latest": {
        const section = sectionData(manifest, block.section);
        const entries = block.entries.map((entry, index) => entryData(context, entry, { sectionUrl: section.url, shows: section, place: index + 1 }));
        const unpinned = block.entries.filter((entry) => !entry.pinned);
        const pinned = entries.filter((entry) => entry.pinned);
        const cuts = { first: entries[0] ?? null, afterFirst: entries.slice(1), firstThree: entries.slice(0, 3), afterThree: entries.slice(3) };
        const onlyPhotos = block.entries.length > 0 && block.entries.every((entry) => entry.onlyPhotos);
        return { ...empty, latest: { section, entries, pinned, years: byYear(context, unpinned, entries.filter((entry) => !entry.pinned)), ...cuts, isLead: false, onlyPhotos, besideIntro: false } };
      }
      case "projects": {
        const section = sectionData(manifest, block.section);
        return { ...empty, projects: { section, entries: block.entries.map((entry, index) => entryData(context, entry, { sectionUrl: section.url, shows: section, place: index + 1 })) } };
      }
      case "page":
        return { ...empty, page: { entry: entryData(context, block.entry) } };
      case "notes":
        return { ...empty, notes: { entries: block.entries.map((entry) => entryData(context, entry)), url: safePath(block.path) } };
    }
  });
  const lead = mapped.find((block) => block.latest?.entries.length)?.latest ?? null;
  if (lead) lead.isLead = true;
  mapped.forEach((block, index) => {
    const next = mapped[index + 1]?.latest;
    if (!block.intro || !next || next.isLead || next.entries.length !== 1) return;
    block.intro.story = next.entries[0] ?? null;
    next.besideIntro = true;
  });
  return { ...commonData(context, manifest), home: { hasIntro: blocks.some((block) => block.kind === "intro"), lead, tags: homeTags(mapped), blocks: mapped } };
}

function homeTags(blocks: readonly HomeData["home"]["blocks"][number][]): TemplateLink[] {
  const byUrl = new Map<string, TemplateLink>();
  for (const block of blocks) for (const entry of block.latest?.entries ?? []) for (const tag of entry.tags) if (!byUrl.has(tag.url)) byUrl.set(tag.url, tag);
  return [...byUrl.values()].slice(0, HOME_TAGS);
}

function introData(text: string): TemplateIntro {
  const paragraphs = paragraphsOf(text);
  const quoted = paragraphs.find((paragraph) => QUOTATION.test(paragraph));
  const [, quote = "", by = ""] = (quoted && QUOTATION.exec(quoted)) || [];
  return { story: null, paragraphs, quote: quoted ? { text: quote, by } : null, rest: paragraphs.filter((paragraph) => paragraph !== quoted) };
}

/** Text with blank lines between paragraphs, as the owner types the intro. */
export const paragraphsOf = (text: string): string[] =>
  text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);

export function entryPageData(context: PageContext, manifest: ThemeManifest, entry: PublishedEntry, related: RelatedEntries): EntryData {
  const support = context.site.support;
  const share = related.share?.enabled && related.share.links.length > 0 ? related.share : null;
  const relatedEntry = (target: PublishedEntry | null) => (target ? entryData(context, target) : null);
  return {
    ...commonData(context, manifest),
    entry: entryData(context, entry),
    related: { older: relatedEntry(related.older), newer: relatedEntry(related.newer), get latest() { return related.latest.map((target) => entryData(context, target)); }, number: related.position ? twoDigits(related.position) : "" },
    comments: related.comments ? { count: related.comments.count, open: related.comments.open } : null,
    share: share ? { underTitle: share.placement !== "end", belowPost: share.placement !== "title" } : null,
    support: support && support.placement === "end-of-post" ? { url: support.url, buttonText: support.buttonText, provider: support.provider } : null,
    contactForm: Boolean(context.contactForm),
    policyPage: Boolean(context.policyPage),
  };
}

export function listPageData(context: PageContext, manifest: ThemeManifest, section: SectionInfo, list: ListData): ListPageData {
  const shown = sectionData(manifest, section);
  return { ...commonData(context, manifest, section.path), section: shown, list: listData(context, list, { sectionUrl: shown.url, shows: section }) };
}

export function tagPageData(context: PageContext, manifest: ThemeManifest, term: TermRef, list: ListData): TagData {
  const url = safePath(term.path ?? `/tag/${term.slug}`);
  return { ...commonData(context, manifest), tag: { name: term.name, url, count: term.count ?? list.total }, list: listData(context, list, {}) };
}

export function authorPageData(context: PageContext, manifest: ThemeManifest, author: AuthorProfile, list: ListData): AuthorData {
  return { ...commonData(context, manifest), author: authorData(author), list: listData(context, list, {}) };
}

export function searchPageData(context: PageContext, manifest: ThemeManifest, page: SearchShellData): SearchData {
  const recent = page.recent ? { section: sectionData(manifest, page.recent.section), entries: page.recent.entries.map((entry) => entryData(context, entry)) } : null;
  return { ...commonData(context, manifest), search: { results: page.results, recent } };
}

/** The menu's links to section lists: where a visitor with a broken link most likely wanted to go. */
export function notFoundData(context: PageContext, manifest: ThemeManifest): NotFoundData {
  const { menus, reading } = context.site;
  const sectionPaths = new Set(reading.sections.map((section) => section.path));
  const links = (menus.header.length ? menus.header : menus.footer).flatMap((link) => {
    const url = safeUrl(link.url);
    return url && sectionPaths.has(link.url) ? [{ label: link.label, url, nameInSentence: nameInSentence(link.label) }] : [];
  });
  return { ...commonData(context, manifest), notFound: { sections: links } };
}
