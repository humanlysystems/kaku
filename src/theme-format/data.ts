// The plain data each template reads, one function per page kind, built from the render data every
// theme receives (src/render/types.ts). Templates have no expressions, so anything a theme would
// otherwise compute (years for a list, a project's status label, which layout is in use, the
// footer's copyright line) is worked out here once. Every field is listed, with an example, in the
// theme reference (./reference.ts writes themes/minimal/REFERENCE.txt from ./schema.ts), and a test
// checks that what these functions return matches that schema.

import { safeUrl, type SafeHtml } from "../lib/html";
import { entryLink } from "../render/entry-fields";
import { yearOf } from "../../themes/shared/dates";
import { nameInSentence } from "../../themes/shared/labels";
import { privacyLinks } from "../../themes/shared/privacy";
import type { AuthorProfile, HomeBlockData, ListData, MediaRef, MenuLink, NotesHomeBlockData, PageContext, PublishedEntry, RelatedEntries, SearchShellData, SectionInfo, TermRef, ThemeManifest } from "../render/types";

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
  cover: TemplateImage | null;
  coverFull: boolean;
  coverInline: boolean;
  coverCaption: string;
  pageWidth: PublishedEntry["pageWidth"];
  publishedAt: string;
  updatedAt: string;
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
  menus: { header: TemplateHeaderLink[]; footer: TemplateMenuItem[]; headerShown: boolean; footerIsMain: boolean };
  options: Record<string, string | boolean>;
  page: { path: string };
}

export interface HomeData extends CommonData {
  home: {
    hasIntro: boolean;
    blocks: {
      number: number;
      intro: { paragraphs: string[] } | null;
      latest: { section: TemplateSection; entries: TemplateEntry[]; pinned: TemplateEntry[]; years: TemplateList["years"] } | null;
      projects: { section: TemplateSection; entries: TemplateEntry[] } | null;
      page: { entry: TemplateEntry } | null;
      notes: { entries: TemplateEntry[]; url: string } | null;
    }[];
  };
}

export interface EntryData extends CommonData {
  entry: TemplateEntry;
  related: { older: TemplateEntry | null; newer: TemplateEntry | null; latest: TemplateEntry[] };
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
function projectData(entry: PublishedEntry, sectionUrl: string, sections: PageContext["site"]["reading"]["sections"]): TemplateProject {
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
  return {
    line: asText(fields.line) || asText(fields.oneLine),
    group: asText(fields.group),
    status: STATUS_LABELS[asText(fields.status)] ?? "Active",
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
 * One entry as templates see it. In a section's list, `cover` is empty when the section's Layouts
 * setting hides covers, so a template asks one question: is there a cover to show.
 */
export function entryData(context: PageContext, entry: PublishedEntry, options: { sectionUrl?: string; showCover?: boolean } = {}): TemplateEntry {
  const cover = options.showCover === false ? null : imageData(entry.cover);
  const shownStyle = cover ? entry.coverStyle : "none";
  const term = (tag: TermRef) => (tag.path ? [{ label: tag.name, url: safePath(tag.path) }] : []);
  return {
    title: entry.title,
    subtitle: entry.subtitle,
    url: safePath(entryLink(entry)),
    excerpt: entry.excerpt,
    html: entry.html,
    cover,
    coverFull: shownStyle === "full",
    coverInline: shownStyle === "inline",
    coverCaption: entry.coverCaption,
    pageWidth: entry.pageWidth,
    publishedAt: entry.publishedAt,
    updatedAt: entry.updatedAt,
    author: entry.author || context.site.ownerName || context.site.title,
    readingMinutes: entry.readingMinutes,
    tags: entry.tags.flatMap(term),
    category: entry.category ? { name: entry.category.name } : null,
    isPost: entry.type === "post",
    isPage: entry.type === "page",
    isProject: entry.type === "project",
    isNote: entry.type === "note",
    isPhotoPost: entry.format === "photo",
    photoCount: entry.photoCount,
    pinned: entry.pinned,
    authorProfile: entry.authorProfile ? { ...authorData(entry.authorProfile), showBox: entry.authorProfile.showBox } : null,
    contents: entry.contents.map(({ id, text }) => ({ id, text })),
    project: entry.type === "project" ? projectData(entry, options.sectionUrl ?? safePath(entry.section ?? "/"), context.site.reading.sections) : null,
  };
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

/**
 * Each option the theme declares, at its first value. No Appearance › Style mock shows a control for
 * theme options, so there is no stored choice to read.
 */
function optionValues(manifest: ThemeManifest): Record<string, string | boolean> {
  return Object.fromEntries((manifest.options ?? []).flatMap((option) => (option.values[0] === undefined ? [] : [[option.name, option.values[0]]])));
}

/** The site's tags in alphabetical order, as MinimalTagCounts lists them, with the page's own tag marked. */
function tagLinks(tags: readonly TermRef[], path: string): CommonData["site"]["tags"] {
  return tags
    .flatMap((tag) => (tag.path ? [{ label: tag.name, url: safePath(tag.path), count: tag.count ?? 0, ariaCurrent: (tag.path === path || path.startsWith(`${tag.path}/page/`) ? "page" : "") as "page" | "" }] : []))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function commonData(context: PageContext, manifest: ThemeManifest): CommonData {
  const { site } = context;
  const header = headerLinks(site.menus.header);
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
      tags: tagLinks(site.tags, context.path),
    },
    menus: { header, footer: menuItems(site.menus.footer), headerShown: !placementOff && header.length > 0, footerIsMain: placementOff || header.length === 0 },
    options: optionValues(manifest),
    page: { path: context.path },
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
  const chosen = Object.entries(section.layoutOptions).filter(([name, value]) => (declared[name] ?? []).includes(value));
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

function listData(context: PageContext, list: ListData, options: { sectionUrl?: string; showCover?: boolean }): TemplateList {
  const entries = list.entries.map((entry) => entryData(context, entry, options));
  const { page, pages, previous, next } = list.pagination;
  // A list that leads with its pinned entries draws them as their own group before the years, as the
  // home page does (MinimalHomePinned); otherwise an older pinned post would break the years' order.
  const apart = (entry: { pinned: boolean }) => Boolean(list.pinnedFirst) && entry.pinned;
  const years = byYear(context, list.entries.filter((entry) => !apart(entry)), entries.filter((entry) => !apart(entry)));
  return { entries, pinned: entries.filter(apart), years, groups: byGroup(entries), total: list.total, pagination: { page, pages, paged: pages > 1, newer: previous, older: next } };
}

export function homeData(context: PageContext, manifest: ThemeManifest, blocks: readonly NotesHomeBlockData[]): HomeData {
  const mapped = blocks.map((block, index): HomeData["home"]["blocks"][number] => {
    const empty = { number: index + 1, intro: null, latest: null, projects: null, page: null, notes: null };
    switch (block.kind) {
      case "intro":
        return { ...empty, intro: { paragraphs: paragraphsOf(block.text) } };
      case "latest": {
        const section = sectionData(manifest, block.section);
        const entries = block.entries.map((entry) => entryData(context, entry, { sectionUrl: section.url }));
        const unpinned = block.entries.filter((entry) => !entry.pinned);
        const pinned = entries.filter((entry) => entry.pinned);
        return { ...empty, latest: { section, entries, pinned, years: byYear(context, unpinned, entries.filter((entry) => !entry.pinned)) } };
      }
      case "projects": {
        const section = sectionData(manifest, block.section);
        return { ...empty, projects: { section, entries: block.entries.map((entry) => entryData(context, entry, { sectionUrl: section.url })) } };
      }
      case "page":
        return { ...empty, page: { entry: entryData(context, block.entry) } };
      case "notes":
        return { ...empty, notes: { entries: block.entries.map((entry) => entryData(context, entry)), url: safePath(block.path) } };
    }
  });
  return { ...commonData(context, manifest), home: { hasIntro: blocks.some((block) => block.kind === "intro"), blocks: mapped } };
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
    related: { older: relatedEntry(related.older), newer: relatedEntry(related.newer), latest: related.latest.map((target) => entryData(context, target)) },
    comments: related.comments ? { count: related.comments.count, open: related.comments.open } : null,
    share: share ? { underTitle: share.placement !== "end", belowPost: share.placement !== "title" } : null,
    support: support && support.placement === "end-of-post" ? { url: support.url, buttonText: support.buttonText, provider: support.provider } : null,
    contactForm: Boolean(context.contactForm),
    policyPage: Boolean(context.policyPage),
  };
}

export function listPageData(context: PageContext, manifest: ThemeManifest, section: SectionInfo, list: ListData): ListPageData {
  const shown = sectionData(manifest, section);
  return { ...commonData(context, manifest), section: shown, list: listData(context, list, { sectionUrl: shown.url, showCover: section.showCovers }) };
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
