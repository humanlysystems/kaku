// The data a theme receives. Themes are trusted first-party code, but they still get only plain
// values: never bindings, never raw database rows. Everything here comes from one site version's build
// input, so a page never mixes two moments.

import type { ThemeOption } from "./theme-options";
import type { SafeHtml } from "../lib/html";
import type { HomeBlock, SettingsGroups, ShareButton, SocialNetwork } from "../db/settings";
import type { PublicSupportLink } from "./input";
import type { ThemeStyle } from "./theme-style";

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
  /** Published posts, notes and projects with this tag, for tag lists. Set on tags only. */
  count?: number;
  /** The tag's own Atom feed, such as /tag/walking/feed.xml. Set on tags only. */
  feedPath?: string;
}

/** The public profile of an entry's author (Your account › Profile), and their author page. */
export interface AuthorProfile {
  /** The display name. */
  name: string;
  slug: string;
  /** The author page listing their published posts, such as /author/sam-lee. */
  path: string;
  photo: MediaRef | null;
  /** Up to 200 characters of plain text; empty when none is written. */
  bio: string;
  /** An http or https address; null when none is set. */
  website: string | null;
  social: SocialLink[];
  /** "Show my author box on posts": themes draw the box after the text only when this is true. */
  showBox: boolean;
}

/** One top-level heading of a post: its anchor id and its text, for the contents list. */
export interface ContentsItem {
  id: string;
  text: string;
}

export interface PublishedEntry {
  id: string;
  type: "post" | "note" | "page" | "project";
  path: string;
  /** The list a post belongs to, such as /blog; null for pages. */
  section: string | null;
  title: string;
  subtitle: string;
  /** The body as HTML, already made safe; empty when nothing is written. */
  html: SafeHtml;
  /** The body as plain text. */
  text: string;
  /** True when the body holds photos and nothing else. */
  onlyPhotos: boolean;
  /**
   * A post's Format: "photo" shows its photos large, hides its cover and appears as a picture with no
   * excerpt in lists. A post whose author never picked one is a photo post when it holds only photos.
   * Notes, pages and projects are always "standard".
   */
  format: "standard" | "photo";
  /** The body's first photo; a photo post with no cover shows it in lists. */
  firstPhoto: MediaRef | null;
  /** Photos in the body, images and gallery photos together. */
  photoCount: number;
  /** A project's photos as a gallery, already made safe; empty for other entries and projects without photos. */
  gallery: SafeHtml;
  excerpt: string;
  cover: MediaRef | null;
  /**
   * The picture a photo layout shows. For a project it is its cover, else its gallery's first photo,
   * else its icon (ProjectEditorPortfolio mockup: the first photo is the cover in photo layouts),
   * while `cover` keeps the icon for icon lists. For other entries it is `cover`.
   */
  photoCover: MediaRef | null;
  /** How the post shows its cover: across the page, inside the text column, or not at all. */
  coverStyle: "full" | "inline" | "none";
  /** The line shown under the cover on the post's own page; empty when there is none. */
  coverCaption: string;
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
  /** The author's public profile. Missing for the generated privacy policy and for an author no longer on the site. */
  authorProfile?: AuthorProfile;
  publishedAt: string;
  updatedAt: string;
  /** Pinned to the top of its section: shown first in the section's list and the home page's latest posts. */
  pinned: boolean;
  menuOrder: number;
  readingMinutes: number;
  /**
   * The post's contents list: its top-level headings, each linking to `#id`. Empty unless the post
   * has at least CONTENTS_MIN_HEADINGS of them and its Publish step leaves the list on. Pages and
   * projects never have one.
   */
  contents: ContentsItem[];
}

export interface MenuLink {
  label: string;
  url: string;
  children: MenuLink[];
  /**
   * "page" when the link points at the page being rendered; "section" when it points at a list that
   * page belongs to, such as a post's section or the first page of a paged list.
   */
  current?: "page" | "section";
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
  reading: Pick<SettingsGroups["reading"], "postsPerPage" | "readingTime" | "feedContent" | "feedItems" | "sections">;
  /** Every tag in use on the site, with its count, most used first. */
  tags: TermRef[];
  seo: Pick<SettingsGroups["seo"], "noindex" | "googleVerification" | "bingVerification">;
  dateFormat: SettingsGroups["general"]["dateFormat"];
  timeZone: string;
  /** The support button from Integrations, only when it is on; `placement` says whether it ends every post or only shows where the editor's Support block is. */
  support?: PublicSupportLink;
  /** Cloudflare Web Analytics' site token, only when Integrations has it on; the shared core adds the beacon. */
  webAnalyticsToken?: string;
  /** The Google Analytics measurement ID, only when Integrations has it on; the shared core loads it. */
  googleAnalyticsId?: string;
  /** The cookie notice's text, only while Settings › Privacy has the notice on; the shared core draws the card and themes style it. */
  cookieNotice?: { text: string };
  /** The privacy policy's address, only while the policy is on; themes link it from the footer. */
  privacyPath?: string;
  /** The newsletter signup form, only when Integrations has it on; themes place it at the end of posts and on the home page. */
  newsletter?: NewsletterFormData;
  /** Site search, only while Settings › Reading has it on; themes place `{{> kaku/search-box}}` in the header. */
  search?: SiteSearchData;
}

/**
 * The header search box and the results page (SettingsReadingSearch mockup). The box is a plain GET
 * form to `action` with the query in `q`, so it works without scripts; the page's live search script
 * reads `indexUrl` to show results as the reader types.
 */
export interface SiteSearchData {
  action: "/search";
  indexUrl: "/search-index.json" | "/search-index.json?q=";
  /** The longest query the results page reads; the box's maxlength. */
  maxQueryChars: number;
}

/** One result on the search page. Marked HTML has the matched words in <mark>, everything else escaped. */
export interface SearchResultView {
  title: SafeHtml;
  path: string;
  /** The section's name, "Page" or the projects section's name, as the results list shows under the title. */
  section: string;
  /** Publish date for posts; empty for pages and projects, which show no date on the site. */
  date: string;
  excerpt: SafeHtml;
}

/** What the search page shows for one query (MinimalSearchResults and MinimalSearchEmpty mockups). */
export interface SearchPageData {
  /** The query as the reader typed it, trimmed and cut to the length the page reads. */
  query: string;
  results: SearchResultView[];
  /** Matches across the whole index; results hold at most SEARCH_LIMITS.results of them. */
  total: number;
  /** What search covers, in words, for the no-results line: "posts, pages and projects". */
  covers: string;
}

export interface SectionInfo {
  path: string;
  name: string;
  /** The line under the list's title; empty when the section has none. */
  sectionDescription: string;
  type: "post" | "project";
  layout: string;
  layoutOptions: Record<string, string | number>;
  showCovers: boolean;
  showExcerpts: boolean;
  showDates: boolean;
  /** Entries the section lists, across every page. */
  total: number;
  /** The section's own Atom feed, such as /blog/feed.xml. */
  feedPath: string;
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

/** The home page's Notes block: the newest notes, a pinned one first; `path` is the notes list. */
export interface NotesBlockData {
  kind: "notes";
  entries: PublishedEntry[];
  path: string;
}

/** The home page's blocks as a theme that draws notes receives them. */
export type NotesHomeBlockData = HomeBlockData | NotesBlockData;

export interface ListData {
  entries: PublishedEntry[];
  pagination: Pagination;
  /** Entries in the whole list, across every page. */
  total: number;
  /** The list puts its pinned entries first (a post section or the notes list), so a theme can group them apart. */
  pinnedFirst?: boolean;
}

/** Entries around the one being shown, for previous and next links and "latest" strips. */
export interface RelatedEntries {
  /** The next newer post in the same section, or the previous project in the manual order. */
  newer: PublishedEntry | null;
  older: PublishedEntry | null;
  /** A project's place in the projects' own order, counting from 1. Missing for posts and pages. */
  position?: number;
  /** Up to three other recent posts from the same section, newest first. Empty for pages and projects. */
  latest: PublishedEntry[];
  /**
   * The post's comments and form. Missing for pages and projects, when comments are off for the
   * site or for this post, and in site versions built before comments existed.
   */
  comments?: CommentsData;
  /** The share buttons. Missing on the generated privacy policy. */
  share?: ShareData;
}

/** One share button. Every one is a plain link: no social site's script loads and nothing tracks the reader. */
export interface ShareLink {
  button: ShareButton;
  /** The button's text, such as Facebook or Copy link. */
  label: string;
  /**
   * The address the link opens. For Copy link and Share… it is the entry's own address, which the
   * theme's button copies or hands to the phone's share sheet (navigator.share).
   */
  url: string;
}

export interface ShareData {
  /** False when Settings › Reading has sharing off, the entry's section or type is left out, or the post turns it off. */
  enabled: boolean;
  /** Under the title, below the post, or both. */
  placement: "title" | "end" | "both";
  /** In the order Settings › Reading lists them; empty when sharing is off. */
  links: ShareLink[];
}

/** One comment and its replies. Deleted comments keep their place, with no name or text, while replies remain. */
export interface CommentView {
  id: string;
  parentId: string | null;
  /** Empty when deleted. */
  name: string;
  /** Written by the site's owner or an editor: themes show the Author badge. */
  isAuthor: boolean;
  /** The text escaped, in paragraphs, with links marked rel="nofollow ugc noopener". Empty when deleted. */
  bodyHtml: SafeHtml;
  createdAt: string;
  deleted: boolean;
  /** False at the deepest level, where the theme shows no Reply link; always false when deleted. */
  canReply: boolean;
  children: CommentView[];
}

/**
 * A notice the form's handler sends the visitor back to, by fragment: the redirect goes to
 * `<page>?…#<id>`, so a theme shows each notice with CSS (`:target`) and needs no script.
 */
export interface FormNotice {
  id: string;
  kind: "success" | "error";
  text: string;
}

export interface CommentsData {
  /** False once the post is older than the site's close-after age: the list shows, the form does not. */
  open: boolean;
  /** Comments shown, not counting deleted ones. */
  count: number;
  threads: CommentView[];
  /** Levels of nesting allowed, counting top-level comments; 0 means replies are off. */
  maxDepth: number;
  /**
   * The form posts these fields, by name: entry_id (hidden), parent_id (a radio per comment the
   * visitor may reply to, plus an empty one for a new comment, so Reply and Cancel reply work as
   * labels with no script), name, email, body, website (the honeypot, which must stay empty and out
   * of sight) and Turnstile's cf-turnstile-response.
   */
  form: {
    action: "/_kaku/forms/comment";
    entryId: string;
    turnstileSiteKey: string;
    /** A line under the form, such as that some comments wait for approval. */
    notice: string;
    /**
     * Which outside services check the comment and what each receives, shown with the form so a
     * visitor knows before sending; null when no outside check is on.
     */
    checkedBy: string | null;
    /** Every notice the handler can send the visitor back to; render each, hidden unless targeted. */
    notices: FormNotice[];
  };
}

/** The contact form, on the page at /contact when Email and forms has it on. */
export interface ContactFormData {
  action: "/_kaku/forms/contact";
  turnstileSiteKey: string;
  /** The site's contact address, for a theme that offers it next to the form; null when none is set. */
  showEmail: string | null;
  /** The line beside the submit button about what the visitor's address is used for. */
  emailNote: string;
  /** Which outside services check the message and what each receives; null when no outside check is on. */
  checkedBy: string | null;
  /** Fields posted, by name: name, email, body, website (the hidden honeypot) and cf-turnstile-response. Render every notice, hidden unless targeted. */
  notices: FormNotice[];
}

/**
 * The newsletter signup form. Fields posted, by name: email, page (the path to come back to, hidden),
 * website (the hidden honeypot) and cf-turnstile-response. Render every notice, hidden unless targeted.
 */
export interface NewsletterFormData {
  action: "/_kaku/forms/newsletter";
  turnstileSiteKey: string;
  /** The line under the field about where the address goes. */
  note: string;
  notices: FormNotice[];
}

/** What every page template receives besides its own data. */
export interface PageContext {
  site: SiteData;
  /** The path being rendered. */
  path: string;
  /** Formats an ISO date with the site's date format and time zone. */
  formatDate(iso: string): string;
  /** The URL of one of the theme's own files (fonts, images), as listed in the site version. */
  asset(name: string): string;
  /** Set only on the page at /contact, when the contact form is on. */
  contactForm?: ContactFormData;
  /** True only on the generated privacy policy, which ends with its own date line. */
  policyPage?: boolean;
}

/** A page template's result. The shared core adds the document head around it. */
export interface RenderedBody {
  body: SafeHtml;
  /** Extra classes on <body>, such as the layout in use. */
  bodyClass?: string;
  /** The page holds share buttons whose Copy link and Share… need Kaku's share script. */
  shareScript?: boolean;
  /** The page holds the search box, whose live results need Kaku's search script. */
  searchScript?: boolean;
  /** The page holds a contents list, whose link to the heading being read needs Kaku's contents script. */
  contentsScript?: boolean;
  /**
   * The page holds pictures in loading frames (class "shot"), which need Kaku's image-frames script
   * in <head>, before the first paint (src/lib/image-frames-script.ts).
   */
  imageFrames?: boolean;
}

export interface ThemeLayout {
  id: string;
  label: string;
  kind: "photo" | "text";
  options?: Record<string, readonly (string | number)[]>;
  /** The details this layout never draws, so Appearance offers no switch for them; missing means it draws them all. */
  hides?: Partial<Record<"post" | "project", readonly LayoutDetail[]>>;
}

/** The parts of a list row that Appearance › Layouts can switch off. On a project they are its icon, its line and its status. */
export const LAYOUT_DETAILS = ["covers", "excerpts", "dates"] as const;
export type LayoutDetail = (typeof LAYOUT_DETAILS)[number];

/** The theme categories Appearance filters by. See docs/design.md, "Themes". */
export const THEME_CATEGORIES = ["minimal", "editorial", "magazine", "fashion", "portfolio", "photography", "travel", "tech", "art-and-comic"] as const;
export type ThemeCategory = (typeof THEME_CATEGORIES)[number];

/** theme.json: what the admin reads without running theme code. See docs/design.md, "What a theme is made of". */
export interface ThemeManifest {
  name: string;
  version: string;
  author: string;
  categories: ThemeCategory[];
  modes: ("light" | "dark" | "auto")[];
  defaultMode: "light" | "dark" | "auto";
  accents: string[];
  /** The tone an accent takes on the theme's dark background, for accents drawn too dark for it. */
  accentsOnDark?: Record<string, string>;
  fonts: { heading: string[]; body: string[] };
  layouts: ThemeLayout[];
  imageShape: string;
  noImage: "text-card" | "hide-image";
  menuDefault: "top" | "left" | "right" | "off";
  /** Where the theme can draw the header menu; all three when left out. */
  menuPlaces?: ("top" | "left" | "right")[];
  textCase: "as-written" | "lower";
  motion: "none" | "fade-in";
  homeDefault: string[];
  socialLinks: "header" | "footer" | "none";
  options?: ThemeOption[];
  /** The colours and parts Appearance › Style › Advanced offers. A theme without it keeps the accent and font choices only. */
  style?: ThemeStyle;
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
  /**
   * Notes as a theme that has its own drawing for them: the notes list at /notes, pinned notes first,
   * and the home page with Notes blocks among the others. A theme without it draws the list with its
   * section list, and its home page gets each Notes block as a list of latest entries.
   */
  notes?: {
    list(context: PageContext, list: ListData): RenderedBody;
    home(context: PageContext, blocks: NotesHomeBlockData[]): RenderedBody;
  };
  /**
   * An author page. A theme without one has each author page drawn by its section list, titled with
   * the author's name and bio (drawAuthorPage in site.ts).
   */
  author?(context: PageContext, author: AuthorProfile, list: ListData): RenderedBody;
  /**
   * The search page as the site version stores it, with SEARCH_MARKER where the Worker writes the
   * form and results for each query. A theme without one has it drawn by its page template.
   */
  search?(context: PageContext, page: SearchShellData): RenderedBody;
  notFound(context: PageContext): RenderedBody;
  /** Scripts under the theme's assets/scripts, by their name in `assets`; every page loads them with defer. */
  scripts?: string[];
  /** True for a theme the owner uploaded, whose scripts load only once the owner turns them on. */
  uploaded?: boolean;
}

/** What the search page's shell shows besides the results Kaku writes in for each query (MinimalSearchEmpty mockup). */
export interface SearchShellData {
  /** The results part: SEARCH_MARKER, replaced by the form and the results of each query. */
  results: SafeHtml;
  /** The newest posts of the first posts section, offered when a query finds nothing; null when there is none. */
  recent: { section: SectionInfo; entries: PublishedEntry[] } | null;
}

export type { HomeBlock };
