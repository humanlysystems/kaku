// Colours code blocks when a site version is built, so pages carry coloured spans and no script.
// highlight.js escapes the code itself and adds only <span class="hljs-..."> around tokens; the
// colours come from each theme's code.css (themes/shared/code.css), which a theme can override.

import hljs, { type LanguageFn } from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import php from "highlight.js/lib/languages/php";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { type CodeLanguage, CODE_LANGUAGES } from "../content/code-languages";
import { escapeHtml } from "../lib/html";

const GRAMMARS: Record<CodeLanguage, LanguageFn> = {
  bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json, kotlin, php, python, ruby, rust, sql, swift, typescript, xml, yaml,
};
for (const { id } of CODE_LANGUAGES) hljs.registerLanguage(id, GRAMMARS[id]);

/**
 * Code longer than this is shown as plain text: colouring is linear in the code's length, and the
 * build of a site version runs every post, so one very long block cannot use the build's CPU time.
 */
const MAX_COLOURED_CHARS = 20_000;

/** highlight.js's coloured HTML for the code, or null when it has no language, is too long, or the grammar fails. */
function colouredHtml(code: string, language: string): string | null {
  if (!language || code.length > MAX_COLOURED_CHARS || !hljs.getLanguage(language)) return null;
  try {
    return hljs.highlight(code, { language, ignoreIllegals: true }).value;
  } catch {
    // A grammar that throws on odd input leaves the code readable as plain text.
    return null;
  }
}

/**
 * The inside of a code element: the code coloured for its language, or escaped plain text when it has
 * no language, is too long, or the highlighter fails on it.
 */
export const codeHtml = (code: string, language: string): string => colouredHtml(code, language) ?? escapeHtml(code);

/** One coloured stretch of code: character offsets into the code and the highlight.js classes for it. */
export interface CodeToken {
  from: number;
  to: number;
  className: string;
}

/** The characters highlight.js escapes, each standing for one character of the code. */
const ESCAPED_CHARACTER = /^&(?:amp|lt|gt|quot|#x27|#39);$/;

/**
 * The coloured stretches of the code, for the editor to draw the same colours the site shows. They are
 * read back from highlight.js's HTML, which holds only its own spans and escaped text; nested spans
 * give nested stretches.
 */
export function codeTokens(code: string, language: string): CodeToken[] {
  const html = colouredHtml(code, language);
  if (html === null) return [];
  const tokens: CodeToken[] = [];
  const open: { from: number; className: string }[] = [];
  let offset = 0;
  for (const [piece, className] of html.matchAll(/<span class="([^"]*)">|<\/span>|&[#\w]+;|[^<&]+/g)) {
    if (className !== undefined) open.push({ from: offset, className });
    else if (piece === "</span>") {
      const start = open.pop();
      if (start && offset > start.from) tokens.push({ from: start.from, to: offset, className: start.className });
    } else offset += ESCAPED_CHARACTER.test(piece) ? 1 : piece.length;
  }
  return tokens;
}
