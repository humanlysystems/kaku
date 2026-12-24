// Reads one theme folder (theme.json, templates/, assets/) into a ThemeBundle: the manifest, every
// template read into its tree and checked, and the stylesheets with their url()s pointing at the
// theme's own files. The build runs this on each bundled theme (scripts/build-themes.mjs), so a
// mistake in a bundled template fails the build; an uploaded theme goes through the same function.

import type { ThemeAsset, ThemeManifest } from "../render/types";
import { CheckBudget, checkTemplate, mergedSchema } from "./check";
import { readStylesheet } from "./css";
import { TemplateError } from "./errors";
import { MAX_ASSET_PATH_CHARS, MAX_STYLESHEET_ERRORS, MAX_THEME_CSS_CHARS, MAX_THEME_TEMPLATE_CHARS } from "./limits";
import { readManifest } from "./manifest";
import { isPartialFileName, parseTemplate } from "./parser";
import { REQUIRED_TEMPLATES, TEMPLATE_FALLBACK, TEMPLATE_NAMES, templateSchema, type TemplateName } from "./schema";
import type { ParsedTemplate } from "./types";

export interface ThemeBundle {
  manifest: ThemeManifest;
  /** Each template the theme holds; a missing one falls back through TEMPLATE_FALLBACK. */
  templates: Partial<Record<TemplateName, ParsedTemplate>> & Record<"base" | "home" | "post" | "list" | "not-found", ParsedTemplate>;
  partials: Record<string, ParsedTemplate>;
  /** The stylesheets in name order, joined, with asset(<path>) for each file they load. */
  css: string;
  /** Fonts and pictures under assets/, by their path there. */
  assets: Record<string, ThemeAsset>;
  /** Scripts under assets/scripts, by their path under assets/; each is also in `assets`, so a site version copies it. */
  scripts: string[];
}

/** A file of the theme folder, by its path inside the folder: text for templates, JSON and CSS. */
export type ThemeFiles = ReadonlyMap<string, string | Uint8Array>;

const CONTENT_TYPES: Record<string, string> = { woff2: "font/woff2", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif", js: "text/javascript; charset=utf-8" };
const ASSET_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const DRAWN: readonly TemplateName[] = ["base", "home", "post", "page", "project", "note", "list", "notes", "tag", "not-found"];
/** Templates Kaku draws only when the theme has the file; without it, site.ts draws the page another way. */
const DRAWN_WHEN_PRESENT: readonly TemplateName[] = ["author", "search"];

const extensionOf = (path: string): string => path.slice(path.lastIndexOf(".") + 1).toLowerCase();

/**
 * A file's size for the total limits: characters for text, bytes for anything else, which is never
 * fewer than its characters once decoded. Nothing is decoded just to be measured.
 */
function sizeOf(files: ThemeFiles, path: string): number {
  const file = files.get(path);
  return file === undefined ? 0 : typeof file === "string" ? file.length : file.byteLength;
}

function textOf(files: ThemeFiles, path: string): string | null {
  const file = files.get(path);
  return file === undefined ? null : typeof file === "string" ? file : new TextDecoder().decode(file);
}

/** The template that draws `name`: its own file, else the first fallback the theme holds. */
export function templateFileFor(templates: ThemeBundle["templates"], name: TemplateName): ParsedTemplate {
  let current: TemplateName | undefined = name;
  while (current) {
    const found = templates[current];
    if (found) return found;
    current = TEMPLATE_FALLBACK[current];
  }
  return templates.post;
}

function readTemplates(files: ThemeFiles, errors: TemplateError[]): { templates: Partial<Record<TemplateName, ParsedTemplate>>; partials: Record<string, ParsedTemplate> } {
  const templates: Partial<Record<TemplateName, ParsedTemplate>> = {};
  const partials: Record<string, ParsedTemplate> = {};
  for (const path of [...files.keys()].filter((name) => name.startsWith("templates/")).sort()) {
    const source = textOf(files, path) ?? "";
    const partialName = path.match(/^templates\/partials\/(.+)\.html$/)?.[1];
    const templateName = path.match(/^templates\/([a-z-]+)\.html$/)?.[1] as TemplateName | undefined;
    if (!partialName && !(templateName && TEMPLATE_NAMES.includes(templateName))) {
      errors.push(new TemplateError(path, null, `is not a template Kaku draws. Templates are ${TEMPLATE_NAMES.map((name) => `${name}.html`).join(", ")}; shared pieces go in templates/partials/.`));
      continue;
    }
    if (partialName && !isPartialFileName(partialName)) {
      errors.push(new TemplateError(path, null, "is not a partial name. Partials are named with lowercase letters, digits and hyphens, like card.html or cards/wide.html."));
      continue;
    }
    try {
      const parsed = parseTemplate(source, path);
      if (partialName) partials[partialName] = parsed;
      else if (templateName) templates[templateName] = parsed;
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
      errors.push(error);
    }
  }
  return { templates, partials };
}

/**
 * Where a bundled theme's fonts, pictures and scripts sit in Kaku's static assets. The assets service
 * answers everything under /_kaku/themes/ (src/app.ts), and the draft preview links a theme's files
 * there before any site version holds them, so the theme build copies them to public/_kaku/themes/<name>/.
 */
export const bundledAssetFolder = (name: string): string => `/_kaku/themes/${name}`;

function readAssets(name: string, files: ThemeFiles, errors: TemplateError[]): { assets: Record<string, ThemeAsset>; scripts: string[]; stylesheets: string[] } {
  const assets: Record<string, ThemeAsset> = {};
  const scripts: string[] = [];
  const stylesheets: string[] = [];
  for (const path of [...files.keys()].filter((file) => file.startsWith("assets/")).sort()) {
    const inside = path.slice("assets/".length);
    const extension = extensionOf(path);
    // An asset name is compared whole each time a template names it, so a long one would make every
    // check step that names it slow.
    if (inside.length > MAX_ASSET_PATH_CHARS) errors.push(new TemplateError(path, null, `is a path of ${inside.length} characters under assets/; the limit is ${MAX_ASSET_PATH_CHARS}.`));
    else if (!ASSET_PATH.test(inside)) errors.push(new TemplateError(path, null, "File names under assets/ may hold only letters, digits, dots, hyphens and underscores."));
    else if (extension === "css" && !inside.includes("/")) stylesheets.push(path);
    else if (extension === "js" && !inside.startsWith("scripts/")) errors.push(new TemplateError(path, null, "is a script outside assets/scripts. A theme's scripts go in assets/scripts."));
    else if (Object.hasOwn(CONTENT_TYPES, extension)) {
      assets[inside] = { source: `${bundledAssetFolder(name)}/${inside}`, contentType: CONTENT_TYPES[extension] ?? "" };
      if (extension === "js") scripts.push(inside);
    }
    else if (extension !== "txt") errors.push(new TemplateError(path, null, "is not a file a theme's assets folder can hold: stylesheets at its top, fonts, pictures, and scripts in assets/scripts."));
  }
  return { assets, scripts, stylesheets };
}

/** Checks every template under each page it draws; one that stands in for another is read as both. */
function checkTemplates(manifest: ThemeManifest, templates: ThemeBundle["templates"], partials: Record<string, ParsedTemplate>, assets: ReadonlySet<string>, budget: CheckBudget): TemplateError[] {
  const served = new Map<ParsedTemplate, TemplateName[]>();
  for (const name of DRAWN) {
    const file = templateFileFor(templates, name);
    served.set(file, [...(served.get(file) ?? []), name]);
  }
  for (const name of DRAWN_WHEN_PRESENT) {
    const file = templates[name];
    if (file) served.set(file, [...(served.get(file) ?? []), name]);
  }
  return [...served].flatMap(([file, names]) => checkTemplate(file, mergedSchema(names.map((name) => templateSchema(name, manifest))), { partials, assets, budget }));
}

/** Reads and checks a theme folder. Returns the bundle, or every mistake found with its file and line. */
/** `budget` is shared with the upload's own later checks, so one upload has one step and error limit. */
export function compileTheme(name: string, files: ThemeFiles, budget: CheckBudget = new CheckBudget()): { bundle: ThemeBundle; errors: [] } | { bundle: null; errors: TemplateError[] } {
  const manifestText = textOf(files, "theme.json");
  if (manifestText === null) return { bundle: null, errors: [new TemplateError("theme.json", null, "is missing.")] };
  const read = readManifest(manifestText);
  if (!read.manifest) return { bundle: null, errors: read.errors };
  const templateChars = [...files.keys()].filter((path) => path.startsWith("templates/")).reduce((total, path) => total + sizeOf(files, path), 0);
  // Every parsed template is held while the theme is checked, so their total is capped before any is read.
  if (templateChars > MAX_THEME_TEMPLATE_CHARS) return { bundle: null, errors: [new TemplateError("templates", null, `The templates hold ${templateChars} characters together; the limit is ${MAX_THEME_TEMPLATE_CHARS}.`)] };
  const errors: TemplateError[] = [];
  const { templates, partials } = readTemplates(files, errors);
  for (const required of REQUIRED_TEMPLATES) if (!templates[required] && !errors.some((error) => error.file === `templates/${required}.html`)) errors.push(new TemplateError(`templates/${required}.html`, null, "is missing; every theme needs base, home, post, list and not-found."));
  const { assets, scripts, stylesheets } = readAssets(name, files, errors);
  const assetNames = new Set(Object.keys(assets));
  const cssChars = stylesheets.reduce((total, path) => total + sizeOf(files, path), 0);
  if (cssChars > MAX_THEME_CSS_CHARS) return { bundle: null, errors: [...errors, new TemplateError("assets", null, `The stylesheets hold ${cssChars} characters together; the limit is ${MAX_THEME_CSS_CHARS}.`)] };
  // Once the stylesheets hold MAX_STYLESHEET_ERRORS errors the rest are not read, so hundreds of broken
  // sheets cannot each build their own hundred errors.
  const sheets: ReturnType<typeof readStylesheet>[] = [];
  for (const path of stylesheets) {
    if (errors.length >= MAX_STYLESHEET_ERRORS) {
      errors.push(new TemplateError("assets", null, `${stylesheets.length - sheets.length} more stylesheets were not checked; fix the problems above first.`));
      break;
    }
    const sheet = readStylesheet(path, textOf(files, path) ?? "", assetNames);
    sheets.push(sheet);
    errors.push(...sheet.errors);
  }
  if (errors.length > 0) return { bundle: null, errors };
  const complete = templates as ThemeBundle["templates"];
  const checked = checkTemplates(read.manifest, complete, partials, assetNames, budget);
  if (checked.length > 0) return { bundle: null, errors: checked };
  return { bundle: { manifest: read.manifest, templates: complete, partials, css: sheets.map((sheet) => sheet.css).join("\n"), assets, scripts }, errors: [] };
}
