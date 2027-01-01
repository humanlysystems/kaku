// Walks a template's tree with the page's data. Values are only ever read from the data's own fields
// (never a prototype, so `constructor` or `__proto__` find nothing), every value is escaped for the
// place it sits, and the walk stops at the limits in ./limits.ts.

import { SafeHtml, escapeHtml, escapeText, safeUrl } from "../lib/html";
import { TemplateRenderError } from "./errors";
import { runHelper, type HelperContext } from "./helpers";
import { MAX_OUTPUT_CHARS, MAX_PARTIAL_DEPTH, MAX_RENDER_STEPS } from "./limits";
import { KAKU_PART_PREFIX, type Escape, type KakuPart, type ParsedTemplate, type PathReference, type TemplateNode } from "./types";

export interface RenderEnvironment {
  partials: Readonly<Record<string, ParsedTemplate>>;
  /** Draws one of Kaku's own parts for the page being rendered. */
  kakuPart(name: KakuPart): SafeHtml | string;
  helpers: HelperContext;
}

interface Loop {
  index: number;
  length: number;
}

interface Frame {
  /** Each {{#each}} item, innermost last; the page's data is first. */
  scopes: unknown[];
  loop: Loop | null;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

function field(value: unknown, name: string): unknown {
  if (Array.isArray(value)) return /^\d+$/.test(name) ? value[Number(name)] : undefined;
  return isPlainObject(value) && Object.hasOwn(value, name) ? value[name] : undefined;
}

function walk(value: unknown, segments: readonly string[], offset = 0): unknown {
  for (let i = offset; i < segments.length; i++) value = field(value, segments[i]!);
  return value;
}

/** A value with no match is undefined, and prints nothing. */
export function lookup(path: PathReference, frame: Frame): unknown {
  if (path.kind === "loop") {
    const { loop } = frame;
    if (!loop) return undefined;
    return path.variable === "index" ? loop.index : path.variable === "first" ? loop.index === 0 : loop.index === loop.length - 1;
  }
  if (path.kind === "this") return walk(frame.scopes.at(-1), path.segments);
  const first = path.segments[0];
  for (let depth = frame.scopes.length - 1; depth >= 0; depth--) {
    const scope = frame.scopes[depth];
    if (first !== undefined && isPlainObject(scope) && Object.hasOwn(scope, first)) return walk(scope[first], path.segments, 1);
  }
  return undefined;
}

function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof SafeHtml) return value.value.length > 0;
  return Boolean(value);
}

/** A value with a scheme other than http, https or mailto, such as javascript:, inside a link. */
// eslint-disable-next-line no-control-regex
const UNSAFE_SCHEME = /^[\s\u0000-\u001f]*[a-z][a-z0-9+.-]*:/i;
const SAFE_SCHEME = /^[\s]*(?:https?|mailto):/i;

function written(value: unknown, escape: Escape): string {
  if (value instanceof SafeHtml) {
    if (escape === "html") return value.value;
    // Markup has no business in a link: written there it goes through the same checks as text.
    if (escape === "url" || escape === "url-part") return written(value.value, escape);
    return escapeHtml(value.value);
  }
  // Yes/no values, groups and lists print nothing: they are for {{#if}} and {{#each}}.
  if (typeof value !== "string" && typeof value !== "number") return "";
  const text = String(value);
  if (escape === "url") return escapeHtml(safeUrl(text) ?? "");
  if (escape === "url-part") {
    // Browsers drop tabs and newlines inside a URL, so "java\tscript:" is tested with them removed.
    const compact = text.replace(/[\t\n\r]/g, "");
    return UNSAFE_SCHEME.test(compact) && !SAFE_SCHEME.test(compact) ? "" : escapeHtml(text);
  }
  return escape === "html" ? escapeText(text) : escapeHtml(text);
}

class Renderer {
  // Preserve the article as a string fragment while the outer template wraps it.
  private output = "";
  private steps = 0;

  constructor(private readonly environment: RenderEnvironment) {}

  run(template: ParsedTemplate, data: unknown): SafeHtml {
    this.nodes(template.nodes, { scopes: [data], loop: null }, template.file, 0);
    return new SafeHtml(this.output);
  }

  private write(text: string, file: string): void {
    if (!text) return;
    if (this.output.length + text.length > MAX_OUTPUT_CHARS) throw new TemplateRenderError(file, `The page renders to more than ${MAX_OUTPUT_CHARS} characters.`);
    this.output += text;
  }

  /** Counts one node or one loop turn, so even a loop that writes nothing has a cost. */
  private step(file: string): void {
    if (++this.steps > MAX_RENDER_STEPS) throw new TemplateRenderError(file, `The page takes more than ${MAX_RENDER_STEPS} steps to render; a loop inside a loop is the usual cause.`);
  }

  private nodes(nodes: readonly TemplateNode[], frame: Frame, file: string, partialDepth: number): void {
    for (const node of nodes) {
      this.step(file);
      this.node(node, frame, file, partialDepth);
    }
  }

  private node(node: TemplateNode, frame: Frame, file: string, partialDepth: number): void {
    switch (node.type) {
      case "text":
        return this.write(node.text, file);
      case "value":
        return this.write(written(lookup(node.path, frame), node.escape), file);
      case "helper": {
        const args = node.args.map((argument) => (argument.kind === "literal" ? argument.value : lookup(argument, frame)));
        return this.write(written(runHelper(node.name, args, this.environment.helpers), node.escape), file);
      }
      case "if": {
        const chosen = truthy(lookup(node.path, frame)) !== node.negate ? node.then : node.otherwise;
        return this.nodes(chosen, frame, file, partialDepth);
      }
      case "each": {
        const list = lookup(node.path, frame);
        if (!Array.isArray(list) || list.length === 0) return this.nodes(node.otherwise, frame, file, partialDepth);
        // The interpreter is synchronous. Reuse the inner frame, preserving
        // the parent loop and scope for nested blocks and partials.
        const inner = { scopes: [...frame.scopes, undefined], loop: { index: 0, length: list.length } };
        for (let index = 0; index < list.length; index++) {
          if (!(index in list)) continue;
          this.step(file);
          inner.scopes[frame.scopes.length] = list[index];
          inner.loop.index = index;
          this.nodes(node.body, inner, file, partialDepth);
        }
        return;
      }
      case "partial":
        return this.partial(node.name, frame, file, partialDepth);
    }
  }

  private partial(name: string, frame: Frame, file: string, partialDepth: number): void {
    if (name.startsWith(KAKU_PART_PREFIX)) return this.write(String(this.environment.kakuPart(name.slice(KAKU_PART_PREFIX.length) as KakuPart)), file);
    const partial = Object.hasOwn(this.environment.partials, name) ? this.environment.partials[name] : undefined;
    if (!partial) return;
    if (partialDepth >= MAX_PARTIAL_DEPTH) throw new TemplateRenderError(file, `Partials are placed more than ${MAX_PARTIAL_DEPTH} deep.`);
    this.nodes(partial.nodes, frame, partial.file, partialDepth + 1);
  }
}

/** Renders a parsed template with its data. Throws a TemplateRenderError when a limit is reached. */
export const renderTemplate = (template: ParsedTemplate, data: unknown, environment: RenderEnvironment): SafeHtml => new Renderer(environment).run(template, data);
