// Reads a theme's stylesheets. A stylesheet may load only the theme's own files: every url() must
// name a file under assets/, and is rewritten to asset(<path>), which the build turns into that
// file's content-named address in the site version. Anything else is refused, as is @import.

import { LineMap, TemplateError } from "./errors";

const URL_FUNCTION = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi;
const IMPORT = /@import\b/gi;
const FETCHING = /url\(|@import\b|image-set\(|\bsrc\(/gi;
// image-set() and src() also load a quoted string without url(); Kaku refuses them so every file a
// stylesheet loads goes through the url() check below.
const STRING_LOADER = /\b(?:-webkit-)?(image-set|src)\(\s*["']/gi;

/** CSS with its backslash escapes read, to spot a url( or @import spelt with escapes. */
const unescaped = (css: string): string => css.replace(/\\([0-9a-f]{1,6})\s?/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16) || 0xfffd)).replace(/\\(.)/g, "$1");

/** A path inside assets/, from a url() written in the stylesheet at `file`; null when it leaves the folder. */
function resolveInAssets(file: string, reference: string): string | null {
  const folder = file.split("/").slice(1, -1);
  const parts = [...folder];
  for (const part of reference.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

/**
 * One stylesheet at `file` (such as assets/style.css) with each url() rewritten to asset(<path>).
 * `assets` holds the theme's files under assets/, by their path there.
 */
export function readStylesheet(file: string, css: string, assets: ReadonlySet<string>): { css: string; errors: TemplateError[] } {
  const lines = new LineMap(css);
  const errors: TemplateError[] = [];
  for (const match of css.matchAll(IMPORT)) errors.push(new TemplateError(file, lines.at(match.index), "@import is not supported: put each stylesheet in assets/, where Kaku loads them in name order."));
  for (const match of css.matchAll(STRING_LOADER)) errors.push(new TemplateError(file, lines.at(match.index), `${match[1]}() with a quoted address is not supported: write each file as url(), which Kaku checks is in the theme's assets folder.`));
  if ((unescaped(css).match(FETCHING) ?? []).length > (css.match(FETCHING) ?? []).length) errors.push(new TemplateError(file, null, "The stylesheet spells url() or @import with backslash escapes; write them plainly."));
  const rewritten = css.replace(URL_FUNCTION, (whole, double: string | undefined, single: string | undefined, bare: string | undefined, offset: number) => {
    const reference = (double ?? single ?? bare ?? "").trim();
    const outside = /^[a-z][a-z0-9+.-]*:/i.test(reference) || reference.startsWith("/") || reference.startsWith("\\");
    const path = outside ? null : resolveInAssets(file, reference.split(/[?#]/)[0] ?? "");
    if (!path) {
      errors.push(new TemplateError(file, lines.at(offset), `url(${reference}) points outside the theme; a stylesheet loads only files in the theme's assets folder.`));
      return whole;
    }
    if (!assets.has(path)) {
      errors.push(new TemplateError(file, lines.at(offset), `url(${reference}) names assets/${path}, which is not in the theme.`));
      return whole;
    }
    return `asset(${path})`;
  });
  return { css: rewritten, errors };
}
