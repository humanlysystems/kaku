// What Appearance › Style becomes on a page: the settings stylesheet and the classes on <body>. The
// published site, the previews and the admin's own live preview all use this file, so they agree.

import { type StyleChoices, type StyleMode, styleRules, type ThemeStyle } from "./theme-style";

/** The frames Appearance › Style draws around photos in posts (AppearanceStylePhotos mockup). */
export const PHOTO_FRAMES = ["none", "thin", "wide", "polaroid"] as const;
export const FRAME_COLOURS = ["white", "cream", "black", "accent"] as const;

/** Photos in posts: the full-screen view and the frame drawn around each photo. Covers are never framed. */
export interface PhotoSettings {
  fullScreen: boolean;
  frame: (typeof PHOTO_FRAMES)[number];
  frameColour: (typeof FRAME_COLOURS)[number];
  /** With the Polaroid frame, the caption sits in the frame's wide bottom band; off puts it under the frame. */
  polaroidCaption: boolean;
}
export const DEFAULT_PHOTOS: PhotoSettings = { fullScreen: true, frame: "none", frameColour: "white", polaroidCaption: true };

/** The Style settings a page's stylesheet and body classes come from. */
export interface StyleSettings {
  mode: StyleMode | "auto";
  accent: string;
  headingFont: string;
  bodyFont: string;
  textAlign?: "left" | "justify";
  photos?: Partial<PhotoSettings>;
  styles?: StyleChoices;
}

/** Every family a site's style names: headings, body text, and the parts with a font of their own. */
export const fontFamiliesOf = ({ headingFont, bodyFont, styles }: Pick<StyleSettings, "headingFont" | "bodyFont" | "styles">): string[] => [...new Set([headingFont, bodyFont, ...Object.values(styles?.type ?? {}).flatMap(({ font }) => font ?? [])])];

/** Photo settings published before Appearance › Style had them read as the defaults. */
const photosOf = (appearance: Pick<StyleSettings, "photos">): PhotoSettings => ({ ...DEFAULT_PHOTOS, ...(appearance.photos ?? {}) });

/**
 * Classes Kaku adds to <body> from Style settings, beside the theme's own: the photo frame, whether a
 * Polaroid frame holds the caption, whether photos open full screen (the shared photo viewer looks
 * for this class), and justified text.
 */
export function styleClasses(appearance: Pick<StyleSettings, "photos" | "textAlign">): string[] {
  const photos = photosOf(appearance);
  return [
    `kaku-frame-${photos.frame}`,
    photos.frame === "polaroid" && photos.polaroidCaption ? "kaku-caption-band" : "",
    photos.fullScreen ? "kaku-photo-viewer" : "",
    appearance.textAlign === "justify" ? "kaku-text-justify" : "",
  ].filter(Boolean);
}

/** The frame colours Appearance › Style offers. Cream is a warm paper white that reads as a mount. */
const FRAME_COLOUR: Record<PhotoSettings["frameColour"], string> = { white: "#FFFFFF", cream: "#F3EBD8", black: "#1D1D1F", accent: "var(--accent)" };

/** Frame widths: the side and top width, and the bottom band, which a Polaroid makes deeper for its caption. */
const FRAME_WIDTH: Record<PhotoSettings["frame"], { side: string; bottom: string }> = {
  none: { side: "0", bottom: "0" },
  thin: { side: "1px", bottom: "1px" },
  wide: { side: "14px", bottom: "14px" },
  polaroid: { side: "14px", bottom: "56px" },
};

/** Phones keep text left aligned (AppearanceStyleText mockup); this is the narrowest width that justifies. */
const JUSTIFY_FROM_PX = 641;

/** One font file the theme's own stylesheet does not have, as the settings stylesheet links it. */
export interface FontFaceSource {
  family: string;
  /** One weight, or the range of a variable font. */
  weight: string | number;
  slant: string;
  url: string;
  range?: string;
}

const quoteFont = (font: string) => `"${font.replace(/["\\<>{};]/g, "")}"`;

export function fontFaces(faces: readonly FontFaceSource[]): string {
  return faces
    .map(
      // swap shows the text in the fallback font at once and changes to this one when it arrives.
      ({ family, weight, slant, url, range }) =>
        `@font-face{font-family:${quoteFont(family)};src:url("${url.replace(/["\\()]/g, "")}") format("woff2");font-weight:${weight};font-style:${slant};font-display:swap;${range ? `unicode-range:${range};` : ""}}\n`,
    )
    .join("");
}

/** The box around every table of a text (src/render/body.ts). It stands here so that uploaded themes have it as well. */
const TABLE_SCROLL = ".table-scroll{overflow-x:auto}\n";

// An author-inserted break separates text. Reserve the theme's faint lines for decorative borders.
// Explicit line colours from Appearance are applied after this default.
const ARTICLE_DIVIDER = ".prose hr{display:block;width:100%;height:0;background:none;opacity:1;color:inherit;border:0;border-top:1px solid currentColor}\n";

/**
 * CSS variables from Style settings; themes read these instead of fixed values:
 * --accent, --accent-on-dark, --font-heading, --font-body, --text-align and --text-hyphens (justified
 * only from JUSTIFY_FROM_PX wide), --photo-frame-colour, --photo-frame-side and --photo-frame-bottom.
 * Fonts in use that the theme does not ship come first as @font-face rules, so --font-heading can name
 * them, and the owner's own colours and type for single parts come last (src/render/theme-style.ts).
 */
export function styleVariables(appearance: StyleSettings, manifest: { accentsOnDark?: Readonly<Record<string, string>>; style?: ThemeStyle } = {}, faces: readonly FontFaceSource[] = []): string {
  const accent = /^#[0-9a-f]{6}$/i.test(appearance.accent) ? appearance.accent : "#C2410C";
  const onDark = manifest.accentsOnDark?.[accent.toUpperCase()];
  const photos = photosOf(appearance);
  const frame = FRAME_WIDTH[photos.frame];
  const justify = appearance.textAlign === "justify" ? `@media (min-width: ${JUSTIFY_FROM_PX}px){:root{--text-align:justify;--text-hyphens:auto;}}\n` : "";
  return `${fontFaces(faces)}:root{--accent:${accent};${onDark ? `--accent-on-dark:${onDark};` : ""}--font-heading:${quoteFont(appearance.headingFont)};--font-body:${quoteFont(appearance.bodyFont)};--text-align:left;--text-hyphens:manual;--photo-frame-colour:${FRAME_COLOUR[photos.frameColour]};--photo-frame-side:${frame.side};--photo-frame-bottom:${frame.bottom};}\n${justify}${TABLE_SCROLL}${ARTICLE_DIVIDER}${styleRules(manifest.style, appearance.styles, appearance.mode)}`;
}
