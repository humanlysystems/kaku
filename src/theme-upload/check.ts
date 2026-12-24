// The check an uploaded theme zip goes through before anything from it is kept (ThemeUploadCheckFailed
// and ThemeUploadCheckPassed mockups; docs/design.md, "Uploading a theme"). The zip is unpacked within
// THEME_UPLOAD_LIMITS by src/lib/unzip.ts, every picture and font is checked from its own bytes, and
// the folder goes through the same template reader as the bundled themes (src/theme-format/compile.ts).
// On top of that, every partial is checked, including one no template places, so no template file in
// the theme is left unchecked. The template reader stops before placeholders when a required template
// is missing or a file is refused; every template that is there is then still checked on its own, so
// one upload lists every problem. The result lists each problem with its file and line, the warnings
// (scripts, no dark mode), the manifest and scripts whenever theme.json could be read, and one row per
// check the mockups show, with "not run" for a check an earlier problem kept from running.

import { THEME_UPLOAD_LIMITS } from "../config";
import { checkWoff2, FontError } from "../fonts/fonts";
import { MediaError, sniffMedia } from "../media/sniff";
import { unzip, type ZipProblem } from "../lib/unzip";
import type { ThemeManifest } from "../render/types";
import { CheckBudget, checkTemplate, mergedSchema } from "../theme-format/check";
import { compileTheme, type ThemeBundle, type ThemeFiles } from "../theme-format/compile";
import { TemplateError } from "../theme-format/errors";
import { MAX_ASSET_PATH_CHARS, MAX_THEME_TEMPLATE_CHARS } from "../theme-format/limits";
import { readManifest } from "../theme-format/manifest";
import { isPartialFileName, parseTemplate } from "../theme-format/parser";
import { REQUIRED_TEMPLATES, TEMPLATE_FALLBACK, TEMPLATE_NAMES, templateSchema, type TemplateName } from "../theme-format/schema";
import type { ParsedTemplate, TemplateNode } from "../theme-format/types";

export type CheckRowKey = "size" | "files" | "types" | "paths" | "templates" | "placeholders" | "manifest";

export interface CheckRow {
  key: CheckRowKey;
  label: string;
  detail: string;
  /** "skipped" (shown as not run) when an earlier problem kept this check from running. */
  state: "passed" | "failed" | "skipped";
}

export interface CheckProblem {
  file: string;
  /** Null for a problem with the whole file. */
  line: number | null;
  reason: string;
}

export interface CheckWarning {
  file: string;
  text: string;
}

export interface ThemeScript {
  /** The path under assets/, such as scripts/menu.js. */
  path: string;
  bytes: number;
}

export interface ThemeCheck {
  passed: boolean;
  zipBytes: number;
  fileCount: number;
  unpackedBytes: number;
  rows: CheckRow[];
  problems: CheckProblem[];
  warnings: CheckWarning[];
  manifest: ThemeManifest | null;
  scripts: ThemeScript[];
  hasScreenshot: boolean;
}

export interface CheckedTheme {
  check: ThemeCheck;
  /** Set only when the check passed. Asset sources still point at the bundled folder; storing rewrites them. */
  bundle: ThemeBundle | null;
  /** The theme folder's files by their path inside it, once a top folder the zip wraps them in is removed. */
  files: Map<string, Uint8Array>;
}

const TEXT_EXTENSIONS = new Set(["html", "json", "css", "txt"]);
const IMAGE_KINDS: Record<string, string> = { png: "png", jpg: "jpeg", jpeg: "jpeg", webp: "webp", avif: "avif" };
const SCREENSHOT = "screenshot.png";
const MB = 1024 * 1024;

const extensionOf = (path: string): string => path.slice(path.lastIndexOf(".") + 1).toLowerCase();
const megabytes = (bytes: number): string => `${(bytes / MB).toFixed(1)} MB`;
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * The theme folder inside the zip. Zipping a folder puts every file under its name, so when theme.json
 * is not at the top and every file shares one first folder, that folder is the theme.
 */
function themeFolderFiles(files: ReadonlyMap<string, { bytes: Uint8Array }>): Map<string, Uint8Array> {
  const paths = [...files.keys()];
  const first = paths[0]?.split("/")[0] ?? "";
  const wrapped = !files.has("theme.json") && paths.length > 0 && paths.every((path) => path.startsWith(`${first}/`));
  return new Map(paths.map((path) => [wrapped ? path.slice(first.length + 1) : path, files.get(path)!.bytes]));
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * The picture's type read from its bytes, null when they are no picture Kaku reads. A picture over the
 * media limits (size in pixels, frames) still throws, with the message that names the limit.
 */
function pictureKind(bytes: Uint8Array): string | null {
  try {
    return sniffMedia(bytes).kind;
  } catch (error) {
    if (error instanceof MediaError && error.message.startsWith("Upload a")) return null;
    throw error;
  }
}

/** Text files as text, others as bytes, the way compileTheme reads a folder; plus each file that fails its own check. */
function readFolder(files: ReadonlyMap<string, Uint8Array>): { folder: Map<string, string | Uint8Array>; problems: CheckProblem[] } {
  const folder = new Map<string, string | Uint8Array>();
  const problems: CheckProblem[] = [];
  for (const [path, bytes] of files) {
    const extension = extensionOf(path);
    try {
      if (TEXT_EXTENSIONS.has(extension)) folder.set(path, utf8.decode(bytes));
      else {
        if (Object.hasOwn(IMAGE_KINDS, extension) && pictureKind(bytes) !== IMAGE_KINDS[extension]) {
          problems.push({ file: path, line: null, reason: `is not a ${extension.toUpperCase()} file, whatever its name says.` });
          continue;
        }
        if (extension === "woff2") checkWoff2(bytes, "font");
        folder.set(path, bytes);
      }
    } catch (error) {
      // The type is read from the file's own bytes, as for media uploads, never from its name alone.
      if (error instanceof TypeError) problems.push({ file: path, line: null, reason: "is not UTF-8 text." });
      else if (error instanceof MediaError || error instanceof FontError) problems.push({ file: path, line: null, reason: `could not be read: ${error.message}` });
      else throw error;
    }
  }
  return { folder, problems };
}

/** The partial names a list of nodes places, directly. */
function placedPartials(nodes: readonly TemplateNode[], found: Set<string>): void {
  for (const node of nodes) {
    if (node.type === "partial") found.add(node.name);
    else if (node.type === "if") placedPartials([...node.then, ...node.otherwise], found);
    else if (node.type === "each") placedPartials([...node.body, ...node.otherwise], found);
  }
}

/**
 * Checks the partials that no template reaches, against every page's fields at once. compileTheme
 * checks a partial only where a template places it; one that is never placed is never drawn, but it is
 * still a file of the theme, and every file of an uploaded theme is checked.
 */
function checkUnplacedPartials(bundle: Pick<ThemeBundle, "manifest" | "templates" | "partials" | "assets">, budget: CheckBudget): TemplateError[] {
  const reached = new Set<string>();
  const queue: ParsedTemplate[] = Object.values(bundle.templates);
  while (queue.length > 0) {
    const names = new Set<string>();
    placedPartials(queue.shift()!.nodes, names);
    for (const name of names) {
      const partial = Object.hasOwn(bundle.partials, name) ? bundle.partials[name] : undefined;
      if (reached.has(name) || !partial) continue;
      reached.add(name);
      queue.push(partial);
    }
  }
  const everyPage = mergedSchema(TEMPLATE_NAMES.map((name) => templateSchema(name, bundle.manifest)));
  return Object.entries(bundle.partials)
    .filter(([name]) => !reached.has(name))
    .flatMap(([, partial]) => checkTemplate(partial, everyPage, { partials: bundle.partials, assets: new Set(Object.keys(bundle.assets)), budget }));
}

/** The first problems of an upload, then one line counting the rest, so a theme of many broken files gets a short answer. */
function capProblems(problems: CheckProblem[]): CheckProblem[] {
  const limit = THEME_UPLOAD_LIMITS.problems;
  return problems.length <= limit ? problems : [...problems.slice(0, limit), { file: "", line: null, reason: `and ${problems.length - limit} more problems.` }];
}

const fromTemplateError = (error: TemplateError): CheckProblem => ({ file: error.file, line: error.at?.line ?? null, reason: error.reason });

/** The asset names templates may point at with asset(): fonts, pictures and scripts under assets/, as the template reader lists them. */
const ASSET_EXTENSIONS = new Set(["woff2", "png", "jpg", "jpeg", "webp", "avif", "js"]);

/**
 * Every template and partial that is present, each read and checked on its own: a template against
 * the pages it draws itself and those that fall back to it among the templates present. Used when
 * the template reader stopped before its placeholder check, so a missing template or a refused file
 * does not hide the placeholder problems of the rest. Where the reader did reach its check, this
 * finds the same problems, which the caller drops as duplicates.
 */
function checkPresentTemplates(folder: ReadonlyMap<string, string | Uint8Array>, manifest: ThemeManifest, budget: CheckBudget): TemplateError[] {
  const errors: TemplateError[] = [];
  const templates: Partial<Record<TemplateName, ParsedTemplate>> = {};
  const partials: Record<string, ParsedTemplate> = {};
  // Templates over their total limit are refused by the reader before any is parsed; parsing them here would undo that.
  const templateChars = [...folder].reduce((total, [path, source]) => total + (path.startsWith("templates/") && typeof source === "string" ? source.length : 0), 0);
  if (templateChars > MAX_THEME_TEMPLATE_CHARS) return [];
  for (const [path, source] of folder) {
    if (typeof source !== "string") continue;
    const partial = /^templates\/partials\/(.+)\.html$/.exec(path)?.[1];
    const template = /^templates\/([a-z-]+)\.html$/.exec(path)?.[1] as TemplateName | undefined;
    // A misnamed partial is reported by compileTheme; skipping it here keeps names like __proto__ out of the table.
    if (partial ? !isPartialFileName(partial) : !(template && TEMPLATE_NAMES.includes(template))) continue;
    try {
      if (partial) partials[partial] = parseTemplate(source, path);
      else templates[template!] = parseTemplate(source, path);
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
      errors.push(error);
    }
  }
  const assets = new Set([...folder.keys()].filter((path) => path.startsWith("assets/") && path.length - "assets/".length <= MAX_ASSET_PATH_CHARS && ASSET_EXTENSIONS.has(extensionOf(path))).map((path) => path.slice("assets/".length)));
  const context = { partials, assets, budget };
  for (const [name, template] of Object.entries(templates) as [TemplateName, ParsedTemplate][]) {
    const served = TEMPLATE_NAMES.filter((other) => other === name || standsInFor(templates, other) === name);
    errors.push(...checkTemplate(template, mergedSchema(served.map((page) => templateSchema(page, manifest))), context));
  }
  // A partial no present template places may belong to a missing one, whose page data it uses, so
  // partials are checked on their own only when every required template is there.
  const complete = REQUIRED_TEMPLATES.every((name) => templates[name]);
  if (complete) errors.push(...checkUnplacedPartials({ manifest, templates: templates as ThemeBundle["templates"], partials, assets: Object.fromEntries([...assets].map((path) => [path, { source: "", contentType: "" }])) }, budget));
  return errors;
}

/** The template among those present that draws `page` when the page has no file of its own; null when none does. */
function standsInFor(templates: Partial<Record<TemplateName, ParsedTemplate>>, page: TemplateName): TemplateName | null {
  if (templates[page]) return null;
  let current = TEMPLATE_FALLBACK[page];
  while (current && !templates[current]) current = TEMPLATE_FALLBACK[current];
  return current ?? null;
}

const problemKey = (problem: CheckProblem): string => `${problem.file}\n${problem.line ?? ""}\n${problem.reason}`;
const fromZipProblem = (problem: ZipProblem, zipName: string): CheckProblem => ({ file: problem.path ?? zipName, line: null, reason: problem.reason });
const isMissingTemplate = (problem: CheckProblem): boolean => problem.line === null && REQUIRED_TEMPLATES.some((name) => problem.file === `templates/${name}.html`) && problem.reason.startsWith("is missing");

/** Which row a template-reader problem belongs to. */
function rowOf(problem: CheckProblem): CheckRowKey {
  if (problem.file === "theme.json") return "manifest";
  if (isMissingTemplate(problem)) return "templates";
  if (problem.file.startsWith("templates/")) return "placeholders";
  return "paths";
}

interface RowInput {
  zipBytes: number;
  fileCount: number;
  stopped: ZipProblem | null;
  /** False when theme.json could not be read, which the placeholder check needs. */
  manifestRead: boolean;
  /** Required templates the folder does not hold. */
  missingTemplates: number;
  zipProblems: ZipProblem[];
  fileProblems: CheckProblem[];
  readerProblems: CheckProblem[];
}

function checkRows(input: RowInput): CheckRow[] {
  const { stopped, zipProblems, fileProblems, readerProblems } = input;
  const limits = THEME_UPLOAD_LIMITS;
  const of = (key: CheckRowKey) => readerProblems.filter((problem) => rowOf(problem) === key);
  const skipped = (key: CheckRowKey, label: string, why = "the zip could not be read"): CheckRow => ({ key, label, detail: `Not run: ${why}`, state: "skipped" });
  const row = (key: CheckRowKey, label: string, failed: boolean, passed: string, failedDetail: string): CheckRow => (stopped && !["size", "files"].includes(key) ? skipped(key, label) : { key, label, detail: failed ? failedDetail : passed, state: failed ? "failed" : "passed" });
  const typeProblems = zipProblems.filter((problem) => problem.kind === "type" || problem.kind === "ratio");
  const badTypes = new Set([...typeProblems.map((problem) => extensionOf(problem.path ?? "")), ...fileProblems.map((problem) => extensionOf(problem.file))]);
  const pathProblems = [...zipProblems.filter((problem) => problem.kind === "path" || problem.kind === "duplicate" || problem.kind === "format"), ...of("paths")];
  const missing = input.missingTemplates;
  const placeholders = of("placeholders");
  const manifest = of("manifest");
  return [
    { key: "size", label: "Size", detail: `${megabytes(input.zipBytes)} of ${limits.zipBytes / MB} MB`, state: stopped?.kind === "size" ? "failed" : "passed" },
    { key: "files", label: "Number of files", detail: `${input.fileCount} of ${limits.files}`, state: stopped?.kind === "count" ? "failed" : "passed" },
    row("types", "File types", badTypes.size > 0, "All allowed", badTypes.size === 1 ? "1 file type is not allowed" : `${badTypes.size} file types are not allowed`),
    row("paths", "Paths", pathProblems.length > 0, "Every file is inside the theme folder", `${plural(pathProblems.length, "file is", "files are")} refused`),
    row("templates", "Required templates", missing > 0, `All ${REQUIRED_TEMPLATES.length} present`, `${missing} of ${REQUIRED_TEMPLATES.length} ${missing === 1 ? "is" : "are"} missing`),
    !stopped && !input.manifestRead ? skipped("placeholders", "Placeholders", "theme.json could not be read") : row("placeholders", "Placeholders", placeholders.length > 0, "All valid", `${plural(placeholders.length, "problem", "problems")} in ${plural(new Set(placeholders.map((problem) => problem.file)).size, "template", "templates")}`),
    row("manifest", "theme.json", manifest.length > 0, "Name, version and the rest are filled in", manifest.some((problem) => problem.reason === "is missing.") ? "Missing" : plural(manifest.length, "problem", "problems")),
  ];
}

function warningsFor(manifest: ThemeManifest, scripts: ThemeScript[]): CheckWarning[] {
  const kilobytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;
  // docs/design.md, "Scripts": the public site and the admin share one address, so the warning says
  // what that means for a signed-in owner, not only that the script runs.
  const warnings = scripts.map((script) => ({ file: `assets/${script.path}`, text: `The theme ships a script (${kilobytes(script.bytes)}). It runs on every page of your site, which shares its address with the admin, so it could act for a signed-in owner. Only install themes whose scripts you trust. Its scripts stay off until you turn them on in its details.` }));
  const modes = manifest.modes as readonly string[];
  if (!modes.includes("dark") && !modes.includes("auto")) warnings.push({ file: "theme.json", text: `No dark mode. Style shows Light only while ${manifest.name} is the theme.` });
  return warnings;
}

/** The manifest theme.json holds, or null when it is missing or does not pass. */
function manifestIn(folder: ReadonlyMap<string, string | Uint8Array>): ThemeManifest | null {
  const text = folder.get("theme.json");
  return typeof text === "string" ? readManifest(text).manifest : null;
}

/** The theme's scripts, read from the folder itself, so a failed check lists them too. */
const scriptsIn = (files: ReadonlyMap<string, Uint8Array>): ThemeScript[] =>
  [...files].filter(([path]) => path.startsWith("assets/scripts/") && extensionOf(path) === "js").map(([path, bytes]) => ({ path: path.slice("assets/".length), bytes: bytes.byteLength })).sort((left, right) => left.path.localeCompare(right.path));

/** Checks one uploaded zip. Nothing is stored here; the caller stores the files only when the check passed. */
export async function checkThemeZip(zip: Uint8Array, zipName: string): Promise<CheckedTheme> {
  const limits = THEME_UPLOAD_LIMITS;
  const unzipped = await unzip(zip, { archiveBytes: limits.zipBytes, files: limits.files, unpackedBytes: limits.unpackedBytes, ratio: limits.ratio, allowedExtensions: new Set(limits.extensions) });
  const stopped = unzipped.problems.find((problem) => problem.path === null) ?? null;
  const zipProblems = unzipped.problems.filter((problem) => problem.path !== null);
  const files = stopped ? new Map<string, Uint8Array>() : themeFolderFiles(unzipped.files);
  const { folder, problems: fileProblems } = readFolder(files);
  const budget = new CheckBudget();
  const compiled = stopped ? null : compileTheme("uploaded", folder as ThemeFiles, budget);
  const manifest = compiled?.bundle?.manifest ?? (stopped ? null : manifestIn(folder));
  const missingTemplates = stopped ? [] : REQUIRED_TEMPLATES.filter((name) => !folder.has(`templates/${name}.html`));
  const ownChecks = compiled && !compiled.bundle && manifest ? checkPresentTemplates(folder, manifest, budget) : [];
  const unplaced = compiled?.bundle ? checkUnplacedPartials(compiled.bundle, budget) : [];
  // Without a manifest the reader stops at theme.json, so the missing templates are listed here.
  const missingProblems = manifest ? [] : missingTemplates.map((name) => new TemplateError(`templates/${name}.html`, null, "is missing; every theme needs base, home, post, list and not-found."));
  const seen = new Set<string>();
  const readerProblems = [...(compiled?.errors ?? []), ...missingProblems, ...ownChecks, ...unplaced].map(fromTemplateError).filter((problem) => !seen.has(problemKey(problem)) && seen.add(problemKey(problem)));
  const problems = capProblems([...unzipped.problems.map((problem) => fromZipProblem(problem, zipName)), ...fileProblems, ...readerProblems]);
  const bundle = compiled?.bundle && problems.length === 0 ? compiled.bundle : null;
  const scripts = scriptsIn(files);
  return {
    check: {
      passed: bundle !== null,
      zipBytes: zip.byteLength,
      fileCount: unzipped.entryCount,
      unpackedBytes: unzipped.unpackedBytes,
      rows: checkRows({ zipBytes: zip.byteLength, fileCount: unzipped.entryCount, stopped, manifestRead: manifest !== null, missingTemplates: missingTemplates.length, zipProblems, fileProblems, readerProblems }),
      problems,
      warnings: manifest ? warningsFor(manifest, scripts) : [],
      manifest,
      scripts,
      hasScreenshot: folder.has(SCREENSHOT),
    },
    bundle,
    files,
  };
}

/**
 * The result of a check a stored version passed, made again from what was kept: a version is stored
 * only after a check with no problems, so every row passed and only the warnings depend on the theme.
 * The upload screen shows it when the owner comes back to a checked version.
 */
/**
 * The failed check shown when the checker itself throws: the owner sees a refused theme with one
 * problem naming the zip, every check marked as not run, and nothing is stored.
 */
export function uncheckedTheme(zip: Uint8Array, zipName: string): CheckedTheme {
  const notRun = checkRows({ zipBytes: zip.byteLength, fileCount: 0, stopped: null, manifestRead: false, missingTemplates: 0, zipProblems: [], fileProblems: [], readerProblems: [] });
  return {
    check: {
      passed: false,
      zipBytes: zip.byteLength,
      fileCount: 0,
      unpackedBytes: 0,
      rows: notRun.map((row) => ({ ...row, detail: "Not run: the check stopped on an error", state: "skipped" })),
      problems: [{ file: zipName, line: null, reason: "This theme could not be checked: Kaku stopped on an error while reading it. Nothing was stored." }],
      warnings: [],
      manifest: null,
      scripts: [],
      hasScreenshot: false,
    },
    bundle: null,
    files: new Map(),
  };
}

export function passedCheck(stored: { manifest: ThemeManifest; scripts: ThemeScript[]; zipBytes: number; fileCount: number; unpackedBytes: number; hasScreenshot: boolean }): ThemeCheck {
  const { manifest, scripts, zipBytes, fileCount } = stored;
  return {
    passed: true,
    zipBytes,
    fileCount,
    unpackedBytes: stored.unpackedBytes,
    rows: checkRows({ zipBytes, fileCount, stopped: null, manifestRead: true, missingTemplates: 0, zipProblems: [], fileProblems: [], readerProblems: [] }),
    problems: [],
    warnings: warningsFor(manifest, scripts),
    manifest,
    scripts,
    hasScreenshot: stored.hasScreenshot,
  };
}
