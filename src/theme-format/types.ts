// The tree a template is read into once, when its theme is built or uploaded. Rendering walks this
// tree and never looks at the template text again. Every node is plain JSON, so a bundled theme's
// trees are written into a generated module at build time and an uploaded theme's can be stored.

/** Where in its file a node starts, counting lines and columns from 1. */
export interface SourcePosition {
  line: number;
  column: number;
}

/**
 * How a placed value is written, decided by where it sits in the HTML:
 * - "html": between tags; text is escaped and only a value Kaku marks as SafeHtml goes in as it is.
 * - "attribute": inside a quoted attribute value; always escaped.
 * - "url": first in a link attribute such as href or src; it must pass safeUrl or it writes nothing.
 * - "url-part": further into a link attribute, after literal text; a value carrying a scheme such as
 *   javascript: writes nothing.
 */
export type Escape = "html" | "attribute" | "url" | "url-part";

export type LoopVariable = "index" | "first" | "last";

export type PathReference =
  /** A name looked up from the innermost {{#each}} item outwards, such as entry.title. */
  | { kind: "name"; segments: string[] }
  /** `this` (or `this.x`): the current {{#each}} item, or the page's data outside any loop. */
  | { kind: "this"; segments: string[] }
  | { kind: "loop"; variable: LoopVariable };

export type HelperArgument = PathReference | { kind: "literal"; value: string | number };

export const HELPER_NAMES = ["date", "asset", "first-letter", "plural"] as const;
export type HelperName = (typeof HELPER_NAMES)[number];

export type TemplateNode =
  | { type: "text"; text: string }
  | { type: "value"; path: PathReference; escape: Escape; at: SourcePosition }
  | { type: "helper"; name: HelperName; args: HelperArgument[]; escape: Escape; at: SourcePosition }
  | { type: "if"; path: PathReference; negate: boolean; then: TemplateNode[]; otherwise: TemplateNode[]; at: SourcePosition }
  | { type: "each"; path: PathReference; body: TemplateNode[]; otherwise: TemplateNode[]; at: SourcePosition }
  | { type: "partial"; name: string; at: SourcePosition };

export interface ParsedTemplate {
  /** The file inside the theme folder, such as templates/post.html, for error messages. */
  file: string;
  nodes: TemplateNode[];
}

/** The parts Kaku draws itself, placed with {{> kaku/<name>}}. */
export const KAKU_PARTS = ["comments", "contact-form", "newsletter", "share", "search-box", "cookie-notice", "pagination", "contents"] as const;
export type KakuPart = (typeof KAKU_PARTS)[number];

export const KAKU_PART_PREFIX = "kaku/";

/** A dotted path written back as the template wrote it, for messages. */
export function pathText(path: PathReference): string {
  if (path.kind === "loop") return `@${path.variable}`;
  if (path.kind === "this") return ["this", ...path.segments].join(".");
  return path.segments.join(".");
}
