// Checks the owner's own colours and type (Appearance › Style › Colours and Advanced) before they are
// stored or drawn in a preview. They become CSS, so nothing but known ids, hex colours, known fonts
// and numbers in range gets through, and each refusal names what to change.

import { isKakuFont } from "../fonts/catalogue";
import { STYLE_PARTS, type StylePartId } from "../render/style-parts";
import { type ModeColours, type StyleChoices, LINK_UNDERLINES, STYLE_RANGES, type StyleMode, type StyleSize, type SwatchColour, takesType, type ThemeStyle, type TypeChoice, withoutEmptyStyles } from "../render/theme-style";
import type { ThemeManifest } from "../render/types";
import { badRequest } from "../http/respond";
import { asBody } from "../http/validate";

const HEX = /^#[0-9a-f]{6}$/i;
const FIELD = { field: "styles" };
const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

/** The entries of an object a request sent, with `null` read as an empty object. */
const entriesOf = (value: unknown): [string, unknown][] => Object.entries(asBody(value ?? {}));

function partOf(style: ThemeStyle, id: string, theme: string): StylePartId {
  if (!Object.hasOwn(STYLE_PARTS, id) || !Object.hasOwn(style.parts, id)) throw badRequest(`${theme} has no part called "${id}". Reload Appearance and try again.`, FIELD);
  return id as StylePartId;
}

function hexOf(value: unknown, name: string): string {
  if (typeof value !== "string" || !HEX.test(value)) throw badRequest(`${name} needs a colour written like #C2410C.`, FIELD);
  return value.toUpperCase();
}

function modeColours(value: unknown, style: ThemeStyle, theme: string): ModeColours {
  const body = asBody(value ?? {});
  const swatchNamed = (id: unknown) => {
    const swatch = style.palette.find((entry) => entry.id === id);
    if (!swatch) throw badRequest(`${theme} has no swatch called "${String(id).slice(0, 40)}". Reload Appearance and try again.`, FIELD);
    return swatch;
  };
  const sentPalette = asBody(body.palette ?? {});
  const palette = Object.fromEntries(
    Object.entries(sentPalette).map(([id, colour]): [string, SwatchColour] => {
      const { name } = swatchNamed(id);
      if (typeof colour !== "object" || colour === null) return [id, hexOf(colour, name)];
      const followed = swatchNamed(asBody(colour).swatch);
      // Following is one step long, so a palette cannot go round in a circle.
      if (followed.id === id || typeof sentPalette[followed.id] === "object") throw badRequest(`${name} cannot follow ${followed.name}, which follows another colour.`, FIELD);
      return [id, { swatch: followed.id }];
    }),
  );
  const parts = Object.fromEntries(
    entriesOf(body.parts).map(([id, sent]) => {
      const part = partOf(style, id, theme);
      const choice = asBody(sent);
      return [part, choice.swatch === undefined ? { colour: hexOf(choice.colour, STYLE_PARTS[part].name) } : { swatch: swatchNamed(choice.swatch).id }];
    }),
  );
  return { palette, parts };
}

function typeChoice(value: unknown, name: string, fonts: ReadonlySet<string>): TypeChoice {
  const body = asBody(value);
  const choice: TypeChoice = {};
  if (body.font !== undefined) {
    if (typeof body.font !== "string" || !(fonts.has(body.font) || isKakuFont(body.font))) throw badRequest(`Choose a font from the list for ${name}.`, FIELD);
    choice.font = body.font;
  }
  if (body.weight !== undefined) {
    if (!WEIGHTS.includes(body.weight as number)) throw badRequest(`The weight of ${name} is one of ${WEIGHTS.join(", ")}.`, FIELD);
    choice.weight = body.weight as number;
  }
  for (const [key, { min, max, label }] of Object.entries(STYLE_RANGES) as [StyleSize, (typeof STYLE_RANGES)[StyleSize]][]) {
    const size = body[key];
    if (size === undefined) continue;
    if (typeof size !== "number" || !(size >= min && size <= max)) throw badRequest(`${label} of ${name} is from ${min} to ${max}.`, FIELD);
    choice[key] = Math.round(size * 1000) / 1000;
  }
  return choice;
}

function underlineChoice(value: unknown, name: string): TypeChoice {
  const { underline } = asBody(value);
  if (underline === undefined) return {};
  const known = LINK_UNDERLINES.find((one) => one === underline);
  if (!known) throw badRequest(`The underline of ${name} is one of ${LINK_UNDERLINES.join(", ")}.`, FIELD);
  return { underline: known };
}

/** The styles a save or a preview sends, checked against the theme; undefined when they change nothing. */
export function appearanceStyles(value: unknown, manifest: ThemeManifest, uploadedFonts: readonly string[]): StyleChoices | undefined {
  if (value === undefined || value === null) return undefined;
  const body = asBody(value);
  const { style, name } = manifest;
  if (!style) {
    if (withoutEmptyStyles(body as StyleChoices)) throw badRequest(`${name} has no colours or parts of its own to change.`, FIELD);
    return undefined;
  }
  const modes = (["light", "dark"] as const).filter((mode) => body[mode] !== undefined);
  for (const mode of modes) if (!modesOf(manifest).includes(mode)) throw badRequest(`${name} has no ${mode} colours.`, FIELD);
  const fonts = new Set([...uploadedFonts, ...manifest.fonts.heading, ...manifest.fonts.body]);
  const type = Object.fromEntries(
    entriesOf(body.type).map(([id, sent]) => {
      const part = partOf(style, id, name);
      if (!takesType(style, part)) throw badRequest(`${name} has no text settings for ${STYLE_PARTS[part].name}.`, FIELD);
      return [part, STYLE_PARTS[part].underlined ? underlineChoice(sent, STYLE_PARTS[part].name) : typeChoice(sent, STYLE_PARTS[part].name, fonts)];
    }),
  );
  return withoutEmptyStyles({ ...Object.fromEntries(modes.map((mode) => [mode, modeColours(body[mode], style, name)])), type });
}

/** The palettes a theme has: a theme that offers only Light has no dark one. */
export const modesOf = ({ modes }: Pick<ThemeManifest, "modes">): StyleMode[] => (["light", "dark"] as const).filter((mode) => modes.includes(mode) || modes.includes("auto"));
