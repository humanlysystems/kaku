// Splits a template into text and {{tags}}. The tokenizer knows nothing about HTML or about what a
// tag means; the parser decides both.

import { TemplateError, type LineMap } from "./errors";

export type Token = { kind: "text"; text: string; offset: number } | { kind: "tag"; body: string; offset: number };

const OPEN = "{{";
const CLOSE = "}}";

export function tokenize(source: string, file: string, lines: LineMap): Token[] {
  const tokens: Token[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    const open = source.indexOf(OPEN, cursor);
    if (open === -1) {
      tokens.push({ kind: "text", text: source.slice(cursor), offset: cursor });
      break;
    }
    if (open > cursor) tokens.push({ kind: "text", text: source.slice(cursor, open), offset: cursor });
    if (source[open + OPEN.length] === "{") throw new TemplateError(file, lines.at(open), "Triple braces {{{ }}} are not supported: every value is escaped, and only values Kaku marks as HTML are placed as they are.");
    const close = source.indexOf(CLOSE, open + OPEN.length);
    const nextOpen = source.indexOf(OPEN, open + OPEN.length);
    if (close === -1 || (nextOpen !== -1 && nextOpen < close)) throw new TemplateError(file, lines.at(open), "This {{ has no closing }}.");
    const body = source.slice(open + OPEN.length, close).trim();
    if (!body) throw new TemplateError(file, lines.at(open), "Empty {{ }}: write a placeholder such as {{entry.title}}.");
    tokens.push({ kind: "tag", body, offset: open });
    cursor = close + CLOSE.length;
  }
  return tokens;
}

/**
 * The words of a tag: names and numbers split on spaces, and "quoted strings" kept whole. A quote
 * cannot be escaped inside a string; templates have no need for one.
 */
export function tagWords(body: string): { word: string; quoted: boolean }[] | null {
  const words: { word: string; quoted: boolean }[] = [];
  const pattern = /\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/y;
  let match: RegExpExecArray | null;
  while (pattern.lastIndex < body.length && (match = pattern.exec(body))) {
    const quoted = match[1] ?? match[2];
    words.push(quoted !== undefined ? { word: quoted, quoted: true } : { word: match[3] ?? "", quoted: false });
  }
  // A failed sticky match resets lastIndex to 0, so anything left unread means a stray quote.
  return pattern.lastIndex >= body.length ? words : null;
}
