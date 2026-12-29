// Checks theme.json's optional "style": the palette and the parts Appearance › Style offers for a
// theme (src/render/theme-style.ts). The variable names and colours become CSS, so their form is fixed.

import { STYLE_PARTS } from "../render/style-parts";
import { STYLE_RANGES } from "../render/theme-style";

const HEX = /^#[0-9A-Fa-f]{6}$/;
const ID = /^[a-z][A-Za-z0-9]{0,29}$/;
const VARIABLE = /^--[a-z][a-z0-9-]{0,39}$/;
const MAX_SWATCHES = 24;
const MAX_VARIABLES = 12;
const MAX_NAME = 60;
const BUILT_IN_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isName = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= MAX_NAME;
const isWithin = (value: unknown, min: number, max: number): boolean => typeof value === "number" && value >= min && value <= max;
const isSizePair = (value: unknown): boolean => Array.isArray(value) && value.length === 2 && value.every((size) => isWithin(size, STYLE_RANGES.size.min, STYLE_RANGES.size.max));
const unknownKey = (value: Record<string, unknown>, known: readonly string[]): string | undefined => Object.keys(value).find((key) => !known.includes(key));

function checkSwatch(problems: string[], swatch: unknown, at: number, modes: readonly string[]): string | null {
  const name = `style.palette[${at}]`;
  if (!isRecord(swatch)) {
    problems.push(`${name} must be an object.`);
    return null;
  }
  const extra = unknownKey(swatch, ["id", "name", "vars", "light", "dark", "more"]);
  if (extra) problems.push(`${name} has an unknown field "${extra}".`);
  if (typeof swatch.id !== "string" || !ID.test(swatch.id) || BUILT_IN_NAMES.has(swatch.id)) {
    problems.push(`${name}.id must be a short word such as "accent".`);
    return null;
  }
  if (!isName(swatch.name)) problems.push(`${name}.name must be a text of at most ${MAX_NAME} characters.`);
  if (!Array.isArray(swatch.vars) || swatch.vars.length === 0 || swatch.vars.length > MAX_VARIABLES || !swatch.vars.every((variable) => typeof variable === "string" && VARIABLE.test(variable))) problems.push(`${name}.vars must list 1 to ${MAX_VARIABLES} CSS variables such as "--accent-text".`);
  for (const mode of ["light", "dark"]) {
    if (modes.includes(mode) && swatch[mode] === undefined) problems.push(`${name} needs its ${mode} colour.`);
    else if (swatch[mode] !== undefined && !(typeof swatch[mode] === "string" && HEX.test(swatch[mode]))) problems.push(`${name}.${mode} must be a colour written like "#C2410C".`);
  }
  if (swatch.more !== undefined && typeof swatch.more !== "boolean") problems.push(`${name}.more must be true or false.`);
  return swatch.id;
}

function checkType(problems: string[], name: string, type: unknown): void {
  if (!isRecord(type)) return void problems.push(`${name} must be an object.`);
  const extra = unknownKey(type, ["font", "size", "smaller", "weight", "line", "letter", "above", "below"]);
  if (extra) problems.push(`${name} has an unknown field "${extra}".`);
  if (!isName(type.font)) problems.push(`${name}.font must be "heading", "body" or a font family.`);
  if (!isSizePair(type.size)) problems.push(`${name}.size must be two sizes in px: on a desktop and on a phone.`);
  if (type.smaller !== undefined && !isSizePair(type.smaller)) problems.push(`${name}.smaller must be two sizes in px.`);
  if (!isWithin(type.weight, 1, 1000)) problems.push(`${name}.weight must be a number from 1 to 1000.`);
  for (const key of ["line", "letter", "above", "below"] as const) if (typeof type[key] !== "number" || !Number.isFinite(type[key])) problems.push(`${name}.${key} must be a number.`);
}

/** The problems of a "style" block, each naming its field. `modes` are the palettes the theme needs. */
export function checkStyle(problems: string[], style: unknown, modes: readonly string[]): void {
  if (style === undefined) return;
  if (!isRecord(style) || !Array.isArray(style.palette) || !isRecord(style.parts) || unknownKey(style, ["palette", "parts"])) return void problems.push("style must have a palette list and a parts object, and nothing else.");
  if (style.palette.length === 0 || style.palette.length > MAX_SWATCHES) return void problems.push(`style.palette must list 1 to ${MAX_SWATCHES} colours.`);
  const ids = style.palette.map((swatch, at) => checkSwatch(problems, swatch, at, modes));
  if (new Set(ids).size !== ids.length) problems.push("style.palette must not use an id twice.");
  for (const [id, part] of Object.entries(style.parts)) {
    const name = `style.parts.${id.slice(0, 40)}`;
    if (!Object.hasOwn(STYLE_PARTS, id)) problems.push(`${name} is not a part Kaku knows. The parts are ${Object.keys(STYLE_PARTS).join(", ")}.`);
    else if (!isRecord(part)) problems.push(`${name} must be an object.`);
    else {
      const extra = unknownKey(part, ["name", "swatch", "on", "type"]);
      if (extra) problems.push(`${name} has an unknown field "${extra}".`);
      if (part.name !== undefined && !isName(part.name)) problems.push(`${name}.name must be a text of at most ${MAX_NAME} characters.`);
      if (!ids.includes(part.swatch as string)) problems.push(`${name}.swatch must be the id of a palette colour.`);
      if (part.on !== undefined && !ids.includes(part.on as string)) problems.push(`${name}.on must be the id of a palette colour.`);
      if (part.type !== undefined) checkType(problems, `${name}.type`, part.type);
    }
  }
}
