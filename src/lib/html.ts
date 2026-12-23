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
