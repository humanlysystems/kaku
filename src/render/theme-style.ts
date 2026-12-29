// A theme's palette and the parts that follow it, and what an owner's own choices become in CSS. The
// draft preview, the published site, a restored version, the playground and the admin all read colours
// here, so they cannot disagree. Only what an owner changed is written: an untouched theme gets no rule.

import { STYLE_PARTS, type StylePart, type StylePartId } from "./style-parts";

export type StyleMode = "light" | "dark";

/** One swatch. Two swatches stay apart even when their colours are the same: only the id links a part to one. */
export interface PaletteColour {
  id: string;
  name: string;
  /** The theme's variables that hold this colour. */
  vars: string[];
  light?: string;
  dark?: string;
  /** Shown under More colours. */
  more?: boolean;
}

/** The type a theme draws a part with, in px at the medium text size. */
export interface PartType {
  /** The font setting the part follows, or the family the theme draws it with whatever the settings say. */
  font: string;
  /** On a desktop and on a phone. */
  size: [number, number];
  /** The size of the part's last selector where the theme draws it smaller: H3 beside H2. */
  smaller?: [number, number];
  weight: number;
  line: number;
  letter: number;
  above: number;
  below: number;
}

export interface PartStyle {
  /** The part's name in this theme, where the usual one does not fit: a site mark is not a site name. */
  name?: string;
  /** The swatch the theme gives this part. */
  swatch: string;
  /** The swatch behind a text, for the contrast check. */
  on?: string;
  type?: PartType;
}

export interface ThemeStyle {
  palette: PaletteColour[];
  parts: Partial<Record<StylePartId, PartStyle>>;
}

/** A part with a colour of its own, or linked to another swatch than the theme's. */
export type PartColour = { colour: string } | { swatch: string };
/** A swatch's new colour, or the swatch it follows: two that share one imported colour keep changing together. */
export type SwatchColour = string | { swatch: string };
export interface ModeColours {
  palette: Record<string, SwatchColour>;
  parts: Partial<Record<StylePartId, PartColour>>;
}
export interface TypeChoice {
  font?: string;
  size?: number;
  weight?: number;
  line?: number;
  letter?: number;
  above?: number;
  below?: number;
  /** When links are underlined, where the owner does not leave it to the theme. */
  underline?: LinkUnderline;
}
export const LINK_UNDERLINES = ["always", "hover"] as const;
export type LinkUnderline = (typeof LINK_UNDERLINES)[number];
/** What the owner changed in one theme. Light and dark stay apart; type is shared between them. */
export interface StyleChoices {
  light?: ModeColours;
  dark?: ModeColours;
  type?: Partial<Record<StylePartId, TypeChoice>>;
}

/** What each text setting accepts. The sliders in Appearance show the narrower ranges people use. */
export const STYLE_RANGES = {
  size: { min: 8, max: 200, label: "The size" },
  line: { min: 0.7, max: 3, label: "The line height" },
  letter: { min: -0.2, max: 0.5, label: "The letter spacing" },
  above: { min: 0, max: 240, label: "The space above" },
  below: { min: 0, max: 240, label: "The space below" },
} as const;
export type StyleSize = keyof typeof STYLE_RANGES;

/** The choices without empty groups, or undefined when nothing is left: an untouched theme stores no styles. */
export function withoutEmptyStyles(choices: StyleChoices): StyleChoices | undefined {
  const filled = (group: object | undefined): boolean => Object.keys(group ?? {}).length > 0;
  const type = Object.fromEntries(Object.entries(choices.type ?? {}).filter(([, choice]) => filled(choice)));
  const kept: StyleChoices = {
    ...(filled(choices.light?.palette) || filled(choices.light?.parts) ? { light: choices.light! } : {}),
    ...(filled(choices.dark?.palette) || filled(choices.dark?.parts) ? { dark: choices.dark! } : {}),
    ...(filled(type) ? { type } : {}),
  };
  return filled(kept) ? kept : undefined;
}

/**
 * The choices without anything the theme or the site does not have: a swatch or part a newer version of
 * the theme dropped, or an uploaded font that was removed. The theme's own values stand in for those.
 */
export function fitStyles(choices: StyleChoices | undefined, style: ThemeStyle | undefined, hasFont: (family: string) => boolean): StyleChoices | undefined {
  if (!choices || !style) return undefined;
  const swatches = new Set(style.palette.map(({ id }) => id));
  const only = <T>(group: Record<string, T> | undefined, keep: (id: string, value: T) => boolean) => Object.fromEntries(Object.entries(group ?? {}).filter(([id, value]) => keep(id, value)));
  const colours = (mode: ModeColours | undefined): ModeColours | undefined =>
    mode && { palette: only(mode.palette, (id, value) => swatches.has(id) && (typeof value === "string" || swatches.has(value.swatch))), parts: only(mode.parts as Record<string, PartColour>, (id, value) => Object.hasOwn(style.parts, id) && (!("swatch" in value) || swatches.has(value.swatch))) };
  const type = Object.fromEntries(
    Object.entries(only(choices.type as Record<string, TypeChoice>, (id) => takesType(style, id))).map(([id, { font, ...sizes }]) => [id, font !== undefined && hasFont(font) ? { font, ...sizes } : sizes]),
  );
  const [light, dark] = [colours(choices.light), colours(choices.dark)];
  return withoutEmptyStyles({ ...(light ? { light } : {}), ...(dark ? { dark } : {}), type });
}

/** Whether a theme lets an owner choose anything besides the colour of a part. */
export const takesType = (style: ThemeStyle, id: string): boolean => {
  const part = Object.hasOwn(style.parts, id) ? style.parts[id as StylePartId] : undefined;
  return part !== undefined && (part.type !== undefined || STYLE_PARTS[id as StylePartId].underlined === true);
};

/** Below this width the bundled themes draw their phone sizes. */
const PHONE_MAX_PX = 700;
const ROOT_PX = 16;
/** Repeating :root outweighs the theme's own rules for the same parts, whatever classes they name. */
const STRONG = ":root".repeat(6);
/** The accent swatch also replaces the accent setting, which themes tint and mix in other places. */
const ACCENT = "accent";
const ACCENT_VARS = ["--accent", "--accent-on-dark"];
/** Shades a theme draws between its page and its text. They follow both once an owner changes either. */
const SHARE_OF_TEXT = { "--pressed": 6, "--off": 28, "--field-line": 55 };

export function luminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const share = parseInt(hex.slice(at, at + 2), 16) / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** Where black and white text read equally well. */
const MIDDLE_LUMINANCE = 0.179;
export const isDarkColour = (hex: string): boolean => luminance(hex) < MIDDLE_LUMINANCE;

const rem = (px: number): string => `${Math.round((px / ROOT_PX) * 10000) / 10000}rem`;
const partRule = ({ selectors }: Pick<StylePart, "selectors">, declarations: string[]): string => `${STRONG} :is(${selectors.join(",")}){${declarations.join(";")}}\n`;
const partsOf = <T>(style: ThemeStyle, chosen: Partial<Record<StylePartId, T>> | undefined): [StylePartId, PartStyle, T][] =>
  (Object.keys(STYLE_PARTS) as StylePartId[]).flatMap((id) => (chosen?.[id] !== undefined && style.parts[id] ? [[id, style.parts[id], chosen[id]] as [StylePartId, PartStyle, T]] : []));

function colourRules(style: ThemeStyle, colours: ModeColours | undefined): string {
  if (!colours) return "";
  const variableOf = (id: string) => style.palette.find((swatch) => swatch.id === id)?.vars[0];
  /** One step only: the swatch that is followed has a colour, never another swatch to follow. */
  const colourOf = (id: string): string | undefined => {
    const own = colours.palette[id];
    if (own === undefined || typeof own === "string") return own;
    const followed = colours.palette[own.swatch];
    return typeof followed === "string" ? followed : `var(${variableOf(own.swatch)})`;
  };
  const values = style.palette.flatMap(({ id, vars }) => {
    const colour = colourOf(id);
    return colour ? [...vars, ...(id === ACCENT ? ACCENT_VARS : [])].map((name) => `${name}:${colour}`) : [];
  });
  const [page, text] = [variableOf("page"), variableOf("text")];
  if (page && text && (colours.palette.page || colours.palette.text)) values.push(...Object.entries(SHARE_OF_TEXT).map(([name, share]) => `${name}:color-mix(in srgb,var(${text}) ${share}%,var(${page}))`));
  const newPage = colourOf("page");
  if (newPage?.startsWith("#")) values.push(`color-scheme:${isDarkColour(newPage) ? "dark" : "light"}`);
  // A rule for the menu also covers the entry of the current page, which the theme sets apart.
  const kept = (Object.keys(colours.parts) as StylePartId[]).flatMap((id) => {
    const inner = STYLE_PARTS[id]?.keeps as StylePartId | undefined;
    return inner && style.parts[inner] ? [[inner, { swatch: style.parts[inner].swatch }]] : [];
  });
  const parts = partsOf(style, { ...Object.fromEntries(kept), ...colours.parts } as ModeColours["parts"]).map(([id, , chosen]) => {
    const variable = "swatch" in chosen ? variableOf(chosen.swatch) : undefined;
    const colour = "colour" in chosen ? chosen.colour : variable && `var(${variable})`;
    return colour ? partRule(STYLE_PARTS[id], [`${STYLE_PARTS[id].property}:${colour}`]) : "";
  });
  return `${values.length ? `${STRONG}{${values.join(";")}}\n` : ""}${parts.join("")}`;
}

/** Quoted for CSS, without the characters that could end the string. */
const quoted = (family: string): string => `"${family.replace(/["\\;{}<>]/g, "")}"`;

/** The other sizes of a part whose desktop size changed: on a phone, and of the smaller element it includes. */
function keptProportions(part: StylePart, { size: [desktop, phone], smaller }: PartType, chosen: number): string {
  const at = (px: number) => [`font-size:${rem((chosen * px) / desktop)}`];
  const last = { selectors: part.selectors.slice(-1) };
  const onPhone = (phone === desktop ? "" : partRule(part, at(phone))) + (smaller ? partRule(last, at(smaller[1])) : "");
  return (smaller ? partRule(last, at(smaller[0])) : "") + (onPhone ? `@media (max-width: ${PHONE_MAX_PX}px){${onPhone}}\n` : "");
}

const underlineRules = (when: LinkUnderline): string =>
  when === "always" ? partRule(STYLE_PARTS.links, ["text-decoration-line:underline"]) : partRule(STYLE_PARTS.links, ["text-decoration-line:none"]) + partRule(STYLE_PARTS.linkHover, ["text-decoration-line:underline"]);

function typeRules(style: ThemeStyle, chosen: StyleChoices["type"]): string {
  return partsOf(style, chosen)
    .map(([id, { type }, choice]) => {
      if (choice.underline !== undefined) return underlineRules(choice.underline);
      if (!type) return "";
      const declarations = [
        choice.font !== undefined && `font-family:${quoted(choice.font)},var(--font-${type.font === "body" ? "body" : "heading"})`,
        choice.size !== undefined && `font-size:${rem(choice.size)}`,
        choice.weight !== undefined && `font-weight:${choice.weight}`,
        choice.line !== undefined && `line-height:${choice.line}`,
        choice.letter !== undefined && `letter-spacing:${choice.letter}em`,
      ].filter((rule) => rule !== false);
      const { spaced } = STYLE_PARTS[id];
      const spacing = [choice.above !== undefined && `margin-top:${rem(choice.above)}`, choice.below !== undefined && `margin-bottom:${rem(choice.below)}`].filter((rule) => rule !== false);
      return (
        (declarations.length ? partRule(STYLE_PARTS[id], declarations) : "") +
        (choice.size === undefined ? "" : keptProportions(STYLE_PARTS[id], type, choice.size)) +
        (spacing.length && spaced ? partRule({ selectors: spaced }, spacing) : "")
      );
    })
    .join("");
}

/** The rules for what an owner changed in a theme, or nothing. They come after the theme's stylesheet. */
export function styleRules(style: ThemeStyle | undefined, choices: StyleChoices | undefined, mode: StyleMode | "auto"): string {
  if (!style || !choices) return "";
  const colours = (one: StyleMode) => colourRules(style, choices[one]);
  const inMedia = (query: string, css: string) => (css ? `@media ${query}{${css}}\n` : "");
  const shown = mode === "auto" ? inMedia("not all and (prefers-color-scheme: dark)", colours("light")) + inMedia("(prefers-color-scheme: dark)", colours("dark")) : colours(mode);
  return shown + typeRules(style, choices.type);
}
