// The data a theme receives. Themes are trusted first-party code, but they still get only plain
// values: never bindings, never raw database rows. Everything here comes from one site version's build
// input, so a page never mixes two moments.

import type { SafeHtml } from "../lib/html";
import type { HomeBlock, SettingsGroups, SocialNetwork } from "../db/settings";

export interface MediaRef {
  url: string;
  alt: string;
  width: number | null;
  height: number | null;
  /** `srcset` for the WebP copies, empty when there are none. */
  srcset: string;
  mime: string;
}

export interface TermRef {
  kind: "tag" | "category";
  name: string;
  slug: string;
  /** The tag's archive page, such as /tag/walking. Categories have no page of their own. */
  path: string | null;
}

export interface PublishedEntry {
  id: string;
  type: "post" | "page" | "project";
  path: string;
  /** The list a post belongs to, such as /blog; null for pages. */
  section: string | null;
  title: string;
  subtitle: string;
  /** The body rendered from Markdown and already made safe. */
  html: SafeHtml;
  markdown: string;
  excerpt: string;
  cover: MediaRef | null;
  /** How the post shows its cover: across the page, inside the text column, or not at all. */
  coverStyle: "full" | "inline" | "none";
  /** A page's reading width. */
  pageWidth: "standard" | "wide" | "full";
  seoTitle: string;
  seoDescription: string;
  previewTitle: string;
  previewDescription: string;
  /** Free-form fields: a project's one line, links, group, status and icon live here. */
  fields: Record<string, unknown>;
  tags: TermRef[];
  category: TermRef | null;
  author: string;
  publishedAt: string;
  updatedAt: string;
  pinned: boolean;
  menuOrder: number;
  readingMinutes: number;
}

export interface MenuLink {
  label: string;
  url: string;
  children: MenuLink[];
  /** True when the link points at the page being rendered or one of its parents. */
  current?: boolean;
}

export interface SocialLink {
  network: SocialNetwork;
  /** The network's name, such as GitHub. */
  label: string;
  /** The full profile address, built from the stored handle. */
  url: string;
}

export interface SiteData {
  title: string;
  tagline: string;
  language: string;
  origin: string;
  ownerName: string;
  intro: string;
  icon: MediaRef | null;
  social: SocialLink[];
  menus: { header: MenuLink[]; footer: MenuLink[] };
  appearance: SettingsGroups["appearance"];
  reading: Pick<SettingsGroups["reading"], "postsPerPage" | "readingTime" | "feedContent" | "sections">;
  seo: Pick<SettingsGroups["seo"], "noindex" | "googleVerification" | "bingVerification" | "markdownCopies">;
  dateFormat: SettingsGroups["general"]["dateFormat"];
  timeZone: string;
}

export interface SectionInfo {
  path: string;
  name: string;
  type: "post" | "project";
  layout: string;
  layoutOptions: Record<string, string | number>;
  showCovers: boolean;
  showExcerpts: boolean;
  showDates: boolean;
}

export interface Pagination {
  page: number;
  pages: number;
  previous: string | null;
  next: string | null;
}

export type HomeBlockData =
  | { kind: "intro"; text: string }
  | { kind: "latest"; section: SectionInfo; entries: PublishedEntry[] }
  | { kind: "projects"; section: SectionInfo; entries: PublishedEntry[] }
  | { kind: "page"; entry: PublishedEntry };

export interface ListData {
  entries: PublishedEntry[];
  pagination: Pagination;
  /** Entries in the whole list, across every page. */
  total: number;
}

/** Entries around the one being shown, for previous and next links and "latest" strips. */
export interface RelatedEntries {
  /** The next newer post in the same section, or the previous project in the manual order. */
  newer: PublishedEntry | null;
  older: PublishedEntry | null;
  /** Up to three other recent posts from the same section, newest first. Empty for pages and projects. */
  latest: PublishedEntry[];
}

/** What every page template receives besides its own data. */
export interface PageContext {
  site: SiteData;
  /** The path being rendered, used to mark the current menu link. */
  path: string;
  /** Formats an ISO date with the site's date format and time zone. */
  formatDate(iso: string): string;
  /** The URL of one of the theme's own files (fonts, images), as listed in the site version. */
  asset(name: string): string;
}

/** A page template's result. The shared core adds the document head around it. */
export interface RenderedBody {
  body: SafeHtml;
  /** Extra classes on <body>, such as the layout in use. */
  bodyClass?: string;
}

export interface ThemeLayout {
  id: string;
  label: string;
  kind: "photo" | "text";
  options?: Record<string, readonly (string | number)[]>;
}

/** theme.json: what the admin reads without running theme code. See docs/design.md, "What a theme is made of". */
export interface ThemeManifest {
  name: string;
  modes: ("light" | "dark" | "auto")[];
  defaultMode: "light" | "dark" | "auto";
  accents: string[];
  fonts: { heading: string[]; body: string[] };
  layouts: ThemeLayout[];
  imageShape: string;
  noImage: "text-card" | "hide-image";
  menuDefault: "top" | "left" | "right" | "off";
  textCase: "as-written" | "lower";
  motion: "none" | "fade-in";
  homeDefault: string[];
  socialLinks: "header" | "footer" | "none";
}

export interface ThemeAsset {
  /** Where the file sits in Kaku's static assets, such as /_kaku/fonts/lora-latin-400-normal.woff2. */
  source: string;
  contentType: string;
}

export interface Theme {
  manifest: ThemeManifest;
  /** The theme's one stylesheet. `asset(name)` inside it is replaced by the file's address. */
  css: string;
  assets: Record<string, ThemeAsset>;
  home(context: PageContext, blocks: HomeBlockData[]): RenderedBody;
  entry(context: PageContext, entry: PublishedEntry, related: RelatedEntries): RenderedBody;
  section(context: PageContext, section: SectionInfo, list: ListData): RenderedBody;
  tag(context: PageContext, term: TermRef, list: ListData): RenderedBody;
  notFound(context: PageContext): RenderedBody;
}

export type { HomeBlock };
