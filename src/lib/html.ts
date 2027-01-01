// The one escaping helper. Every theme, admin page and email body that produces HTML builds it with
// the `html` tag, which escapes each interpolated value unless it is already SafeHtml. Escaping for
// text also makes a value safe inside a double-quoted attribute; URLs additionally go through
// safeUrl so a `javascript:` link can never be written.

export class SafeHtml {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };

export const escapeHtml = (value: string): string => value.replace(/[&<>"'`]/g, (character) => ESCAPES[character] ?? character);

/** Letters in a row from which a word may break: wider than a phone in the large type of a title. Scripts that break anywhere are left out. */
const LONG_WORD = /[^\s\p{Ideographic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]{20,}/gu;
/** Up to eight characters, each with its accents and joined emoji. */
const WORD_PIECE = /(?:[^](?:[\p{M}\p{Emoji_Modifier}]|\u200d[^])*){1,8}/gu;

/**
 * Escapes text that stands between tags, and gives a very long word or address places to break. Without them it makes the
 * page wider than a phone, in every theme. Text without such a word is written as escapeHtml writes it.
 */
export function escapeText(value: string): string {
  let out = "";
  let from = 0;
  for (const { 0: word, index } of value.matchAll(LONG_WORD)) {
    out += escapeHtml(value.slice(from, index)) + word.match(WORD_PIECE)!.map(escapeHtml).join("<wbr>");
    from = index + word.length;
  }
  return out + escapeHtml(value.slice(from));
}

type HtmlValue = SafeHtml | string | number | boolean | null | undefined | readonly HtmlValue[];

function renderValue(value: HtmlValue): string {
  if (value === null || value === undefined || value === false) return "";
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(renderValue).join("");
  return escapeHtml(String(value));
}

export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): SafeHtml {
  let out = strings[0] ?? "";
  values.forEach((value, index) => (out += renderValue(value) + (strings[index + 1] ?? "")));
  return new SafeHtml(out);
}

/** Marks trusted markup (an entry body drawn by the renderer, fixed snippets) as already safe. */
export const raw = (value: string): SafeHtml => new SafeHtml(value);

const ALLOWED_SCHEMES = new Set(["https:", "http:", "mailto:"]);

/**
 * Returns the URL if it is a path on this site or uses https, http or mailto, and null otherwise.
 * Protocol-relative URLs (`//host`) are refused because they leave the site.
 */
export function safeUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Browsers drop tabs and newlines inside URLs, which would turn "/\t/host" into "//host".
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) return trimmed;
  if (trimmed.startsWith("#")) return trimmed;
  try {
    return ALLOWED_SCHEMES.has(new URL(trimmed).protocol) ? trimmed : null;
  } catch {
    return null;
  }
}

/** JSON for a `<script type="application/ld+json">` block, with `<` escaped so it cannot close the tag. */
export const jsonForScript = (value: unknown): SafeHtml =>
  new SafeHtml(JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029"));
