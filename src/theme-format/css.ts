// Reads a theme's stylesheets. A stylesheet may load only the theme's own files: every url() must
// name a file under assets/, and is rewritten to asset(<path>), which the build turns into that
// file's content-named address in the site version. Anything else is refused, as is @import.

import { LineMap, TemplateError } from "./errors";
import type { SourcePosition } from "./types";
import { MAX_STYLESHEET_CHARS, MAX_STYLESHEET_ERRORS } from "./limits";

// CSS whitespace is only space, tab, newline, carriage return and form feed: JavaScript's \s also takes
// U+00A0 and others, which a browser reads as part of a bad url token, not as space.
// An unquoted address may hold no *: no asset path needs one, and refusing it keeps a /* inside the
// url, which browsers read as a comment after #url( or éurl(, from ever reaching the output.
// Space after the address belongs to the branch that read one, so a run of spaces can match only one
// way and a long one cannot make the check slow.
const URL_FUNCTION = /(?<![\w-])url\([ \t\n\r\f]*(?:"([^"\\\n]*)"[ \t\n\r\f]*|'([^'\\\n]*)'[ \t\n\r\f]*|([^)\s"'(\\*]+)[ \t\n\r\f]*|)\)/gi;
const IMPORT = /@import\b/gi;
const FETCHING = /url\(|@import\b|image-set\(|\bsrc\(|\bimage\(|\bcross-fade\(/gi;
// image-set() and src() also load a quoted string, or a var() holding one, without url(); image() and
// cross-fade() are specified to as well, though no browser loads that yet. Kaku lets them list only
// url() candidates, so every file a stylesheet loads goes through the url() check below.
const LIST_LOADER = /\b(?:-webkit-)?(image-set|src|image|cross-fade)\(/gi;
// What may follow a candidate's url(): one resolution (2x, 1.5dppx) or percentage (cross-fade's 50%),
// nothing else. An allow-list, because a custom function (--f()), attr() or a later CSS function there
// can add a comma and a quoted address once the browser substitutes it.
// Each run of digits can match only one way, so a long run cannot make the check slow.
const CANDIDATE_TAIL = /^\s*(?:(?:\d+(?:\.\d+)?|\.\d+)(?:x|dppx|dpi|dpcm|%)\s*)?$/i;
// A type() hint in an image-set() candidate holds a MIME type, not an address, so its string may stay.
// The string may hold no backslash or newline, so it ends where a browser ends it.
const TYPE_HINT = /\btype\(\s*(?:"[^"\\\n]*"|'[^'\\\n]*')\s*\)/gi;

/** CSS with its backslash escapes read, to spot a url( or @import spelt with escapes. */
const unescaped = (css: string): string => css.replace(/\\([0-9a-f]{1,6})\s?/gi, (_match, hex: string) => String.fromCodePoint(codePointOf(hex))).replace(/\\(.)/g, "$1");

/** The character a CSS hex escape names; zero, a surrogate or a value past Unicode reads as U+FFFD, as in browsers. */
function codePointOf(hex: string): number {
  const value = Number.parseInt(hex, 16);
  return value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff) ? 0xfffd : value;
}

/**
 * An escape outside a string that spells a letter, @, - or (: such an escape can name a function or
 * an at-rule (u\72l(, @\69mport) the scans would not see, and no stylesheet needs one there.
 */
function spellsName(css: string, index: number): boolean {
  const hex = /^[0-9a-f]{1,6}/i.exec(css.slice(index + 1, index + 7))?.[0];
  const char = hex ? String.fromCodePoint(codePointOf(hex)) : (css[index + 1] ?? "");
  return /[A-Za-z@(-]/.test(char);
}

/** A stylesheet with an escape outside a string that spells part of a name. */
class EscapedName extends Error {}

/**
 * A stylesheet with <!-- or --> outside strings and comments. Browsers read each as a token of its own
 * and start afresh after it, so <!--url( is a url() to them that the scans read as plain text.
 */
class HtmlCommentMarker extends Error {}

/** The index just past the quoted string that opens at `start`, reading backslash escapes inside it. */
function stringEnd(css: string, start: number): number {
  const quote = css[start];
  let index = start + 1;
  // A hex escape takes up to six digits and one space, tab or newline after them, so "\31⏎/*" goes on
  // past that newline, as in browsers (CR and form feed are newlines by now).
  while (index < css.length && css[index] !== quote && css[index] !== "\n") index += css[index] === "\\" ? 1 + (/^[0-9a-f]{1,6}[ \t\n]?/i.exec(css.slice(index + 1, index + 8))?.[0].length ?? 1) : 1;
  return index + 1;
}

/**
 * The CSS with each comment turned into spaces, keeping offsets and line breaks for error lines. It
 * reads escapes and strings as a browser does: `\/*` is an escaped slash and `"/*"` a string, so
 * neither opens a comment that could hide the rule after it from the scans below.
 */
/** A comment or string still open at the end of a stylesheet: joined to the next file, it would run on into it. */
class UnclosedComment extends Error {}

function withoutComments(css: string): string {
  let out = "";
  let index = 0;
  while (index < css.length) {
    const char = css[index]!;
    if (css.startsWith("<!--", index) || css.startsWith("-->", index)) throw new HtmlCommentMarker();
    if (char === "\\") {
      if (spellsName(css, index)) throw new EscapedName();
      out += css.slice(index, index + 2);
      index += 2;
    } else if (startsUnquotedUrl(css, index) && !/[\w-]/.test(css[index - 1] ?? "")) {
      // An unquoted url( is one token up to its ), so a /* inside it is part of the address and opens
      // no comment; reading it as one would hide the rest of the rule from the scans below.
      const end = unquotedUrlEnd(css, index);
      out += css.slice(index, end);
      index = end;
    } else if (char === '"' || char === "'") {
      const end = stringEnd(css, index);
      if (end > css.length) throw new UnclosedComment();
      out += css.slice(index, end);
      index = end;
    } else if (char === "/" && css[index + 1] === "*") {
      const close = css.indexOf("*/", index + 2);
      // Stylesheets are served joined, so a comment left open would run on into the next file.
      if (close === -1) throw new UnclosedComment();
      const end = close === -1 ? css.length : close + 2;
      out += css.slice(index, end).replace(/[^\n]/g, " ");
      index = end;
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

const UNQUOTED_URL_START = /url\([ \t\n\r\f]*(?!["' \t\n\r\f])/iy;

/** Whether an unquoted url( starts at `index`, however much space follows the bracket. */
function startsUnquotedUrl(css: string, index: number): boolean {
  UNQUOTED_URL_START.lastIndex = index;
  return UNQUOTED_URL_START.test(css);
}

/** The index just past the ) ending the unquoted url( at `start`, honouring escapes; the end of the CSS when it never closes. */
function unquotedUrlEnd(css: string, start: number): number {
  let index = css.indexOf("(", start) + 1;
  while (index < css.length && css[index] !== ")") index += css[index] === "\\" ? 2 : 1;
  return Math.min(index + 1, css.length);
}

/** The index of the `)` closing the parenthesis at `open`, skipping strings and nested parentheses; -1 when it never closes. */
function closingParen(css: string, open: number): number {
  let depth = 0;
  let index = open;
  while (index < css.length) {
    const char = css[index]!;
    if (char === "\\") index += 2;
    else if (char === '"' || char === "'") index = stringEnd(css, index);
    else {
      if (char === "(") depth += 1;
      else if (char === ")" && --depth === 0) return index;
      index += 1;
    }
  }
  return -1;
}

/** The candidates of one image-set() or src() argument list, split at its top-level commas. */
function listCandidates(args: string): string[] {
  const candidates: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < args.length) {
    const char = args[index]!;
    if (char === "\\") index += 2;
    else if (char === '"' || char === "'") index = stringEnd(args, index);
    else {
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      else if (char === "," && depth === 0) {
        candidates.push(args.slice(start, index));
        start = index + 1;
      }
      index += 1;
    }
  }
  candidates.push(args.slice(start));
  return candidates;
}

/** Why one candidate of an image-set() or src() list may load a file without the url() check, or null when it is a url(). */
function candidateProblem(name: string, candidate: string): string | null {
  const trimmed = candidate.trim();
  const opensWithUrl = /^url\(/i.test(trimmed);
  const urlEnd = opensWithUrl ? closingParen(trimmed, 3) : -1;
  const rest = (urlEnd === -1 ? trimmed : trimmed.slice(urlEnd + 1)).replace(TYPE_HINT, "");
  if (/["']/.test(rest)) return `${name}() with a quoted address is not supported: write each file as url(), which Kaku checks is in the theme's assets folder.`;
  if (!opensWithUrl || !CANDIDATE_TAIL.test(rest)) return `${name}() may list only url() files, each with at most a size such as 2x or a percentage, not ${trimmed.slice(0, 40) || "nothing"}: write each file as url(), which Kaku checks is in the theme's assets folder.`;
  return null;
}

/**
 * The comment-free CSS with what each quoted string holds turned into spaces, keeping the quotes and
 * every offset. A function name written inside a string, as in content:"image-set(", is text to a
 * browser, so the list check reads this copy and sees only real functions.
 */
function withoutStringContents(scanned: string): string {
  let out = "";
  let index = 0;
  while (index < scanned.length) {
    const char = scanned[index]!;
    if (char === "\\") {
      out += scanned.slice(index, index + 2);
      index += 2;
    } else if (startsUnquotedUrl(scanned, index) && !/[\w-]/.test(scanned[index - 1] ?? "")) {
      const end = unquotedUrlEnd(scanned, index);
      out += scanned.slice(index, end);
      index = end;
    } else if (char === '"' || char === "'") {
      const end = Math.min(stringEnd(scanned, index), scanned.length);
      const inside = scanned.slice(index + 1, end - 1).replace(/[^\n]/g, " ");
      out += char + inside + (end - 1 > index ? scanned[end - 1] : "");
      index = end;
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

/**
 * A stylesheet's errors, at most MAX_STYLESHEET_ERRORS of them and then one line saying how many more:
 * a sheet of nothing but url( would otherwise build an error per match and fill the Worker's memory.
 */
class StylesheetErrors {
  private readonly list: TemplateError[] = [];
  private more = 0;
  constructor(private readonly file: string) {}
  add(at: SourcePosition | null, message: string): void {
    if (this.list.length < MAX_STYLESHEET_ERRORS) this.list.push(new TemplateError(this.file, at, message));
    else this.more += 1;
  }
  done(): TemplateError[] {
    return this.more === 0 ? this.list : [...this.list, new TemplateError(this.file, null, `and ${this.more} more problems like these.`)];
  }
}

/** Errors for every image-set(), -webkit-image-set() and src() whose list holds anything but url() candidates. */
function listLoaderErrors(scanned: string, lines: LineMap, errors: StylesheetErrors): void {
  // `scanned` has its strings blanked, so every match is a real function. A list inside another is
  // already refused, as a candidate that is not a url() or as an unreadable url(), so it is not read
  // again; reading each nested list to its own end would make a deep nest slow to check.
  let checkedTo = -1;
  for (const match of scanned.matchAll(LIST_LOADER)) {
    if (match.index < checkedTo) continue;
    const open = match.index + match[0].length - 1;
    const close = closingParen(scanned, open);
    const name = match[1]!.toLowerCase();
    checkedTo = close === -1 ? scanned.length : close;
    // A list still open at the end of the file would run on into the next joined stylesheet.
    if (close === -1) {
      errors.add(lines.at(match.index), `${name}( is never closed with ); close it, since Kaku joins the theme's stylesheets.`);
      continue;
    }
    // Only the first problem is reported, so the rest of a long list is not turned into messages.
    for (const candidate of listCandidates(scanned.slice(open + 1, close))) {
      const problem = candidateProblem(name, candidate);
      if (problem === null) continue;
      errors.add(lines.at(match.index), problem);
      break;
    }
  }
}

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
export function readStylesheet(file: string, source: string, assets: ReadonlySet<string>): { css: string; errors: TemplateError[] } {
  // Browsers turn CR, CRLF and form feed into a newline before reading CSS; doing the same first
  // keeps strings and comments ending where they end for the browser.
  if (source.length > MAX_STYLESHEET_CHARS) return { css: source, errors: [new TemplateError(file, null, `The stylesheet is ${source.length} characters long; the limit is ${MAX_STYLESHEET_CHARS}.`)] };
  const css = source.replace(/\r\n?|\f/g, "\n");
  const lines = new LineMap(css);
  const errors = new StylesheetErrors(file);
  // Every scan reads the CSS a browser reads: a comment between tokens, as in image-set(/**/"https://x"), hides nothing.
  let scanned: string;
  try {
    scanned = withoutComments(css);
  } catch (error) {
    if (error instanceof HtmlCommentMarker) return { css, errors: [new TemplateError(file, null, "The stylesheet holds <!-- or --> outside a quoted string or a comment; remove them.")] };
    if (error instanceof EscapedName) return { css, errors: [new TemplateError(file, null, "The stylesheet writes a letter, @, - or ( as a backslash escape outside a quoted string; write it plainly.")] };
    if (!(error instanceof UnclosedComment)) throw error;
    return { css, errors: [new TemplateError(file, null, "A /* comment or a quoted string is never closed; close each one, since Kaku joins the theme's stylesheets.")] };
  }
  for (const match of scanned.matchAll(IMPORT)) errors.add(lines.at(match.index), "@import is not supported: put each stylesheet in assets/, where Kaku loads them in name order.");
  listLoaderErrors(withoutStringContents(scanned), lines, errors);
  if ((unescaped(scanned).match(FETCHING) ?? []).length > (scanned.match(FETCHING) ?? []).length) errors.add(null, "The stylesheet spells url() or @import with backslash escapes; write them plainly.");
  // The rewrite reads the comment-free copy too, so url("x"/**/) is one url() to it as to a browser;
  // a url( the pattern cannot read (a comment or stray text inside) is refused rather than left as written.
  const readable = new Set(Array.from(scanned.matchAll(URL_FUNCTION), (match) => match.index));
  for (const match of scanned.matchAll(/(?<![\w-])url\(/gi)) if (!readable.has(match.index)) errors.add(lines.at(match.index), "Write each url() as one address with nothing else inside its brackets.");
  // Each url() is found in the blanked copy, whose offsets match the file, and replaced at that span
  // of the file itself, so the written CSS keeps its comments while url("x"/**/) is still rewritten.
  let rewritten = "";
  let copiedTo = 0;
  for (const match of scanned.matchAll(URL_FUNCTION)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? "";
    checkUrlAt(raw, match.index);
    const path = assetPathFor(raw);
    if (!path || !assets.has(path)) continue;
    rewritten += css.slice(copiedTo, match.index) + `asset(${path})`;
    copiedTo = match.index + match[0].length;
  }
  rewritten += css.slice(copiedTo);
  return { css: rewritten, errors: errors.done() };

  function assetPathFor(raw: string): string | null {
    const reference = raw.trim();
    const outside = /^[a-z][a-z0-9+.-]*:/i.test(reference) || reference.startsWith("/") || reference.startsWith("\\");
    return outside ? null : resolveInAssets(file, reference.split(/[?#]/)[0] ?? "");
  }
  function checkUrlAt(raw: string, offset: number): void {
    const reference = raw.trim();
    const path = assetPathFor(raw);
    if (!path) errors.add(lines.at(offset), `url(${reference}) points outside the theme; a stylesheet loads only files in the theme's assets folder.`);
    else if (!assets.has(path)) errors.add(lines.at(offset), `url(${reference}) names assets/${path}, which is not in the theme.`);
  }
}
