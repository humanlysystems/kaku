// The parts of a page an owner can give their own colour and type, in the groups Appearance › Style ›
// Advanced shows (appearance-style mockup). A theme's manifest says which of them it has and which swatch
// each follows. The selectors cover the class names of the bundled themes; an uploaded theme that uses
// the same class names gets the same controls.

export interface StylePart {
  name: string;
  /** The rule's selectors. A part that is several elements lists them all. */
  selectors: string[];
  property: "color" | "background-color" | "border-color" | "border-left-color" | "outline-color";
  /** The elements that take space above and below. Set when the part stands on its own in the text. */
  spaced?: string[];
  /** The part whose colour and type this one has until it gets its own: H2 alone follows the subheadings. */
  follows?: string;
  /** A part inside this one that the theme sets apart: it keeps the theme's colour when this one changes. */
  keeps?: string;
  /** Whether an owner chooses when the underline shows. */
  underlined?: boolean;
}

export const STYLE_PART_GROUPS = {
  Backgrounds: {
    page: { name: "Page", selectors: ["body"], property: "background-color" },
    header: { name: "Header", selectors: [".site-header", ".masthead", ".header-bar", ".site-rail"], property: "background-color" },
    footer: { name: "Footer", selectors: [".site-footer"], property: "background-color" },
    fields: { name: "Form fields", selectors: [".form-field input", ".form-field textarea", ".search-field", ".search-field input"], property: "background-color" },
    rules: { name: "Lines between rows", selectors: [".site-footer", ".project-rows > li", ".post-nav", ".row", ".pager", ".newsletter", ".prose hr"], property: "border-color" },
  },
  "Site name and menu": {
    siteName: { name: "Site name", selectors: [".site-mark", ".site-name", ".site-name > span:not(.site-tagline)", ".site-title", ".brand"], property: "color" },
    tagline: { name: "Tagline", selectors: [".site-tagline", ".masthead-tagline", ".hero-tagline", ".intro-tagline"], property: "color" },
    menu: { name: "Menu", selectors: [".site-header nav a", ".menu-desktop a", ".menu-wide a", ".menu-main a", ".main-nav a", ".rail-menu a", ".menu-phone-list a"], property: "color", keeps: "current" },
    current: { name: "Current page in the menu", selectors: ["nav a[aria-current]", ".menu-desktop a[aria-current]", ".menu-phone-list a[aria-current]"], property: "color" },
    menuHover: { name: "Menu, pointed at", selectors: ["nav:not(.post-nav, .pager, .pagination) a:hover"], property: "color", follows: "menu" },
  },
  "Titles and headings": {
    title: { name: "Post and page titles", selectors: [".entry-title", ".post-title", ".page-title", "header.title > h1", ".arcana-face > h1"], property: "color", spaced: [".entry-title", ".post-title", ".page-title", "header.title > h1", ".arcana-face > h1"] },
    listTitle: { name: "Titles in lists", selectors: [".dated-row a", ".card-title", ".list-title", ".row-title", ".tile-title", ".item-title", ".cell-title", ".cell-title > a", ".leader-title", ".story-title", ".index-title", ".index-title > a", ".journal-title", ".panel-title", "h3.arcana-title", ".sq .ttl", ".row .mark"], property: "color" },
    subheads: { name: "Subheadings, H2 and H3", selectors: [".prose h2", ".prose h3"], property: "color", spaced: [".prose h2", ".prose h3"] },
    h2: { name: "Subheadings, H2 only", selectors: [".prose h2"], property: "color", spaced: [".prose h2"], follows: "subheads" },
    h3: { name: "Subheadings, H3 only", selectors: [".prose h3"], property: "color", spaced: [".prose h3"], follows: "subheads" },
    standfirst: { name: "Standfirst", selectors: [".standfirst", ".post-subtitle", ".entry-standfirst", ".deck"], property: "color", spaced: [".standfirst", ".post-subtitle", ".entry-standfirst", ".deck"] },
  },
  Reading: {
    paragraphs: { name: "Paragraphs and lists", selectors: [".prose > p", ".prose > ul", ".prose > ol", ".prose li", ".prose li > p"], property: "color", spaced: [".prose > p", ".prose > ul", ".prose > ol"] },
    quotes: { name: "Quotations", selectors: [".prose blockquote", ".prose blockquote p"], property: "color", spaced: [".prose blockquote"] },
    dates: { name: "Dates, captions, author line", selectors: [".entry-meta", ".post-meta", ".byline", "main time", ".prose figcaption"], property: "color" },
    captions: { name: "Captions", selectors: [".prose figcaption", ".photo-block figcaption"], property: "color", follows: "dates" },
    author: { name: "Author name", selectors: [".entry-author", ".byline-name", ".by-name", ".post-author"], property: "color" },
    code: { name: "Code", selectors: [".prose code", ".prose pre code"], property: "color" },
  },
  Links: {
    links: { name: "Links in text", selectors: [".prose a", ".prose p > a"], property: "color", underlined: true },
    visited: { name: "Links already visited", selectors: [".prose a:visited", ".prose p > a:visited"], property: "color", follows: "links" },
    linkHover: { name: "Links in text, pointed at", selectors: [".prose a:hover", ".prose p > a:hover"], property: "color", follows: "links" },
    allLinks: { name: "“All posts” links", selectors: [".more-link", ".text-link", ".more", ".block-more", ".button-link"], property: "color" },
    focus: { name: "Keyboard focus outline", selectors: ["a:focus-visible", "button:focus-visible", "summary:focus-visible"], property: "outline-color" },
  },
  "Buttons and forms": {
    fill: { name: "Button", selectors: [".form-button", ".search-form button", ".newsletter button"], property: "background-color" },
    fillHover: { name: "Button, pointed at", selectors: [".form-button:hover", ".search-form button:hover", ".newsletter button:hover"], property: "background-color", follows: "fill" },
    label: { name: "Button text", selectors: [".form-button", ".search-form button", ".newsletter button"], property: "color" },
    buttonBorder: { name: "Button border", selectors: [".form-button", ".search-form button", ".newsletter button"], property: "border-color" },
    fieldLabel: { name: "Form field labels", selectors: [".form-field", ".form-field > span", ".field-label"], property: "color" },
    fieldText: { name: "Text typed in fields", selectors: [".form-field input", ".form-field textarea", ".search-field input"], property: "color" },
    fieldFocus: { name: "Outline of the field in use", selectors: [".form-field input:focus-visible", ".form-field textarea:focus-visible"], property: "outline-color" },
  },
  "Theme details": {
    bar: { name: "Bar beside quotations", selectors: [".prose blockquote"], property: "border-left-color" },
    tags: { name: "Tags", selectors: [".tags a", ".tags .chip", ".tags .pill", ".row-tags a"], property: "color" },
    found: { name: "Search highlight", selectors: ["mark", ".search-results mark"], property: "background-color" },
  },
} as const satisfies Record<string, Record<string, StylePart>>;

type Groups = typeof STYLE_PART_GROUPS;
export type StylePartId = { [G in keyof Groups]: keyof Groups[G] }[keyof Groups];

export const STYLE_PARTS = Object.assign({}, ...Object.values(STYLE_PART_GROUPS)) as Record<StylePartId, StylePart>;
