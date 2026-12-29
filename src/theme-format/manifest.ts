// Checks a theme.json against its schema. Appearance builds its choices from this file without
// running theme code, so every field is checked here, with a message naming the field. See
// docs/design.md, "What a theme is made of".

import { LAYOUT_DETAILS, THEME_CATEGORIES, type ThemeManifest } from "../render/types";
import { TemplateError } from "./errors";
import { MAX_THEME_OPTIONS } from "./limits";
import { checkStyle } from "./style-block";

const FILE = "theme.json";
const MODES = ["light", "dark", "auto"] as const;
const MENU_PLACES = ["top", "left", "right"] as const;
const HEX = /^#[0-9A-Fa-f]{6}$/;
const ID = /^[a-z][a-z0-9-]{0,39}$/;
// Layout ids, option names and theme option names become keys that Kaku and the admin look up in plain objects, so the
// names every object already has (constructor, valueOf, toString...) are refused.
const BUILT_IN_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype));
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const HOME_BLOCK = /^(?:intro|(?:latest|projects):[a-z0-9][a-z0-9-]*)$/;
const IMAGE_SHAPE = /^\d{1,2}:\d{1,2}$/;
const MAX_TEXT = 80;

const KNOWN_KEYS = new Set(["name", "version", "author", "categories", "modes", "defaultMode", "accents", "accentsOnDark", "style", "fonts", "layouts", "imageShape", "noImage", "menuDefault", "menuPlaces", "textCase", "motion", "homeDefault", "socialLinks", "options"]);

type Problems = string[];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max = MAX_TEXT): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max;
const isTextList = (value: unknown, check: (item: unknown) => boolean = (item) => isText(item)): value is string[] => Array.isArray(value) && value.length > 0 && value.every(check);

function oneOf<T extends string>(problems: Problems, name: string, value: unknown, allowed: readonly T[]): void {
  if (!allowed.includes(value as T)) problems.push(`${name} must be one of ${allowed.join(", ")}.`);
}

function checkHides(problems: Problems, name: string, hides: unknown): void {
  if (hides === undefined) return;
  const isDetail = (detail: unknown) => (LAYOUT_DETAILS as readonly unknown[]).includes(detail);
  const valid = isRecord(hides) && Object.entries(hides).every(([type, details]) => ["post", "project"].includes(type) && isTextList(details, isDetail));
  if (!valid) problems.push(`${name} must map post or project to a list of ${LAYOUT_DETAILS.join(", ")}.`);
}

function checkLayouts(problems: Problems, layouts: unknown): void {
  if (!Array.isArray(layouts) || layouts.length === 0) return void problems.push("layouts must list at least one layout.");
  const ids = new Set<string>();
  layouts.forEach((layout: unknown, index) => {
    const name = `layouts[${index}]`;
    if (!isRecord(layout)) return void problems.push(`${name} must be an object with id, label and kind.`);
    if (typeof layout.id !== "string" || !ID.test(layout.id)) problems.push(`${name}.id must be lowercase letters, digits and hyphens.`);
    else if (BUILT_IN_NAMES.has(layout.id)) problems.push(`${name}.id "${layout.id}" is a reserved name.`);
    else if (ids.has(layout.id)) problems.push(`${name}.id "${layout.id}" is used twice.`);
    else ids.add(layout.id);
    if (!isText(layout.label)) problems.push(`${name}.label must be a short text.`);
    oneOf(problems, `${name}.kind`, layout.kind, ["photo", "text"]);
    checkHides(problems, `${name}.hides`, layout.hides);
    if (layout.options === undefined) return;
    if (!isRecord(layout.options)) return void problems.push(`${name}.options must map each option to its values.`);
    for (const [option, values] of Object.entries(layout.options)) {
      if (!ID.test(option.replace(/[A-Z]/g, (letter) => letter.toLowerCase()))) problems.push(`${name}.options has an option named "${option}"; use letters and digits.`);
      else if (BUILT_IN_NAMES.has(option)) problems.push(`${name}.options has an option named "${option}", which is a reserved name.`);
      if (!Array.isArray(values) || values.length === 0 || !values.every((value) => (typeof value === "string" && ID.test(value)) || (typeof value === "number" && Number.isInteger(value)))) problems.push(`${name}.options.${option} must list its values: short names or whole numbers.`);
    }
  });
}

function checkOptions(problems: Problems, options: unknown): void {
  if (options === undefined) return;
  if (!Array.isArray(options) || options.length > MAX_THEME_OPTIONS) return void problems.push(`options must be a list of at most ${MAX_THEME_OPTIONS} options.`);
  const names = new Set<string>();
  options.forEach((option: unknown, index) => {
    const name = `options[${index}]`;
    if (!isRecord(option)) return void problems.push(`${name} must be an object with name, label and values.`);
    if (typeof option.name !== "string" || !/^[a-z][A-Za-z0-9]{0,39}$/.test(option.name)) problems.push(`${name}.name must start with a lowercase letter and hold only letters and digits.`);
    else if (BUILT_IN_NAMES.has(option.name)) problems.push(`${name}.name "${option.name}" is a reserved name.`);
    else if (names.has(option.name)) problems.push(`${name}.name "${option.name}" is used twice.`);
    else names.add(option.name);
    if (!isText(option.label)) problems.push(`${name}.label must be a short text.`);
    const values = option.values;
    const isSwitch = Array.isArray(values) && values.length === 2 && values.every((value) => typeof value === "boolean") && values[0] !== values[1];
    const isChoice = Array.isArray(values) && values.length >= 2 && values.length <= 8 && values.every((value) => typeof value === "string" && ID.test(value)) && new Set(values).size === values.length;
    if (!isSwitch && !isChoice) problems.push(`${name}.values must be [false, true] for a switch, or two to eight short names for a choice; the first is the default.`);
  });
}

function checkFields(value: Record<string, unknown>): Problems {
  const problems: Problems = [];
  for (const key of Object.keys(value)) if (!KNOWN_KEYS.has(key)) problems.push(`"${key}" is not a theme.json field.`);
  if (!isText(value.name, 60)) problems.push("name must be a text of at most 60 characters.");
  if (typeof value.version !== "string" || !VERSION.test(value.version)) problems.push('version must look like "1.0.0".');
  if (!isText(value.author)) problems.push("author must be a short text.");
  if (!isTextList(value.categories, (item) => (THEME_CATEGORIES as readonly unknown[]).includes(item))) problems.push(`categories must list one or more of ${THEME_CATEGORIES.join(", ")}.`);
  if (!isTextList(value.modes, (item) => (MODES as readonly unknown[]).includes(item))) problems.push("modes must list one or more of light, dark, auto.");
  else if (!value.modes.includes(value.defaultMode as string)) problems.push("defaultMode must be one of the theme's modes.");
  if (!isTextList(value.accents, (item) => typeof item === "string" && HEX.test(item))) problems.push('accents must list colours written like "#C2410C".');
  if (value.accentsOnDark !== undefined && !(isRecord(value.accentsOnDark) && Object.entries(value.accentsOnDark).every(([from, to]) => HEX.test(from) && typeof to === "string" && HEX.test(to)))) problems.push("accentsOnDark must map accent colours to colours.");
  if (!isRecord(value.fonts) || !isTextList(value.fonts.heading) || !isTextList(value.fonts.body)) problems.push("fonts must list heading and body fonts.");
  checkLayouts(problems, value.layouts);
  if (typeof value.imageShape !== "string" || !IMAGE_SHAPE.test(value.imageShape)) problems.push('imageShape must look like "3:2".');
  oneOf(problems, "noImage", value.noImage, ["text-card", "hide-image"]);
  oneOf(problems, "menuDefault", value.menuDefault, ["top", "left", "right", "off"]);
  if (value.menuPlaces !== undefined) {
    if (!isTextList(value.menuPlaces, (item) => (MENU_PLACES as readonly unknown[]).includes(item))) problems.push("menuPlaces must list one or more of top, left, right.");
    else if (value.menuDefault !== "off" && !value.menuPlaces.includes(value.menuDefault as string)) problems.push("menuDefault must be one of the theme's menuPlaces, or off.");
  }
  oneOf(problems, "textCase", value.textCase, ["as-written", "lower"]);
  oneOf(problems, "motion", value.motion, ["none", "fade-in"]);
  if (!Array.isArray(value.homeDefault) || !value.homeDefault.every((block) => typeof block === "string" && HOME_BLOCK.test(block))) problems.push('homeDefault must list blocks such as "intro", "latest:blog" and "projects:work".');
  oneOf(problems, "socialLinks", value.socialLinks, ["header", "footer", "none"]);
  checkOptions(problems, value.options);
  const modes = Array.isArray(value.modes) ? value.modes : [];
  checkStyle(problems, value.style, modes.includes("auto") ? ["light", "dark"] : modes);
  return problems;
}

/** Reads theme.json. Returns the manifest when it is valid, and every problem otherwise. */
export function readManifest(source: string): { manifest: ThemeManifest; errors: [] } | { manifest: null; errors: TemplateError[] } {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    return { manifest: null, errors: [new TemplateError(FILE, null, `is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)] };
  }
  if (!isRecord(value)) return { manifest: null, errors: [new TemplateError(FILE, null, "must be a JSON object.")] };
  const problems = checkFields(value);
  if (problems.length > 0) return { manifest: null, errors: problems.map((problem) => new TemplateError(FILE, null, problem)) };
  return { manifest: value as unknown as ThemeManifest, errors: [] };
}
