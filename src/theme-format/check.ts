// Checks a parsed template against the fields its page receives (./schema.ts): every placeholder
// must name a field, {{#each}} must name a list, a value placed as text must be text, and every
// partial, part, helper argument and asset must exist. Mistakes come back as TemplateErrors with the
// file, line and column, and an unknown name suggests the nearest known one.

import { TemplateError, nearestName } from "./errors";
import { DATE_FORMS } from "./helpers";
import { MAX_CHECK_ERRORS, MAX_CHECK_STEPS, MAX_PARTIAL_DEPTH } from "./limits";
import type { FieldSchema, ObjectSchema } from "./schema";
import { KAKU_PARTS, KAKU_PART_PREFIX, pathText, type HelperArgument, type ParsedTemplate, type PathReference, type SourcePosition, type TemplateNode } from "./types";

export interface CheckContext {
  partials: Readonly<Record<string, ParsedTemplate>>;
  /** The theme's files under assets/, by their path there, such as images/logo.png. */
  assets: ReadonlySet<string>;
  /** Work shared with the other checks of the same theme; each check gets its own when left out. */
  budget?: CheckBudget;
}

/**
 * Work every template check of one theme shares, so a theme with hundreds of partials, each checked on
 * its own, still has one step limit and one error limit.
 */
export class CheckBudget {
  steps = 0;
  errors = 0;
  /** True once the step limit was reported, so later checks of the same theme do not repeat it. */
  spentReported = false;
}

interface Scope {
  /** The schema of each {{#each}} item, innermost last; the page's data is first. */
  scopes: FieldSchema[];
  inLoop: boolean;
}

type Resolved = { ok: true; field: FieldSchema } | { ok: false; reason: string };

const describe = (field: FieldSchema): string => (field.type === "object" ? "a group of fields" : field.type === "list" ? "a list" : field.type === "boolean" ? "a yes/no value" : `a ${field.type} value`);

function fieldsOf(field: FieldSchema | undefined): Record<string, FieldSchema> | null {
  return field?.type === "object" ? field.fields : null;
}

/** Follows segments from a schema node, or explains the first one that is not there. */
function follow(start: FieldSchema, segments: readonly string[], shown: string[], suggest: boolean): Resolved {
  let field = start;
  for (const segment of segments) {
    if (field.type === "list" && /^\d+$/.test(segment)) {
      field = field.item;
    } else {
      const fields = fieldsOf(field);
      // Own keys only, so a name such as constructor is unknown here as it is to the renderer.
      const next = fields && Object.hasOwn(fields, segment) ? fields[segment] : undefined;
      if (!next) {
        const nearest = fields && suggest ? nearestName(segment, Object.keys(fields)) : null;
        const known = [...shown, segment].join(".");
        const hint = nearest ? ` Did you mean "${[...shown, nearest].join(".")}"?` : fields ? "" : ` ${shown.join(".")} is ${describe(field)}, which has no fields.`;
        return { ok: false, reason: `Unknown placeholder "${known}".${hint}` };
      }
      field = next;
    }
    shown.push(segment);
  }
  return { ok: true, field };
}

/** `suggest` is false once the error list is full, so no "Did you mean" is worked out for an error only counted. */
function resolve(path: PathReference, scope: Scope, suggest: boolean): Resolved {
  if (path.kind === "loop") return scope.inLoop ? { ok: true, field: { type: path.variable === "index" ? "number" : "boolean", about: "", example: "" } } : { ok: false, reason: `@${path.variable} works only inside {{#each}}.` };
  const innermost = scope.scopes.at(-1);
  if (path.kind === "this") return innermost ? follow(innermost, path.segments, ["this"], suggest) : { ok: false, reason: "this has nothing to refer to here." };
  const [first] = path.segments;
  for (let depth = scope.scopes.length - 1; depth >= 0; depth--) {
    const fields = fieldsOf(scope.scopes[depth]);
    if (first !== undefined && fields && Object.hasOwn(fields, first)) return follow(scope.scopes[depth] as ObjectSchema, path.segments, [], suggest);
  }
  const nearest = first && suggest ? nearestName(first, scope.scopes.flatMap((field) => Object.keys(fieldsOf(field) ?? {}))) : null;
  return { ok: false, reason: `Unknown placeholder "${pathText(path)}".${nearest ? ` Did you mean "${[nearest, ...path.segments.slice(1)].join(".")}"?` : ""}` };
}

/** Why a field cannot be printed and what to do instead; null when it can be. */
function printAdvice(field: FieldSchema, path: string): string | null {
  if (field.type === "object") return ` Place one of its fields, such as ${path}.${Object.keys(field.fields)[0] ?? "name"}.`;
  if (field.type === "list") return " Repeat it with {{#each}}.";
  return field.type === "boolean" ? " Use it with {{#if}}." : null;
}

/** Thrown when a template's check has read MAX_CHECK_STEPS nodes, as partials placed many times over can make it. */
class CheckBudgetSpent extends Error {}

class Checker {
  readonly errors: TemplateError[] = [];
  /** Errors past MAX_CHECK_ERRORS, counted rather than built. */
  moreErrors = 0;
  readonly budget: CheckBudget;

  constructor(private readonly context: CheckContext) {
    this.budget = context.budget ?? new CheckBudget();
  }

  private fail(file: string, at: SourcePosition, reason: string): void {
    if (this.budget.errors < MAX_CHECK_ERRORS) this.errors.push(new TemplateError(file, at, reason));
    else this.moreErrors += 1;
    this.budget.errors += 1;
  }

  /** False once the error list is full: a suggestion for an error that is only counted is not worked out. */
  private hasRoom(): boolean {
    return this.budget.errors < MAX_CHECK_ERRORS;
  }

  private resolved(file: string, at: SourcePosition, path: PathReference, scope: Scope): FieldSchema | null {
    const result = resolve(path, scope, this.hasRoom());
    if (!result.ok) this.fail(file, at, result.reason);
    return result.ok ? result.field : null;
  }

  nodes(nodes: readonly TemplateNode[], scope: Scope, file: string, partialDepth: number): void {
    for (const node of nodes) this.node(node, scope, file, partialDepth);
  }

  private node(node: TemplateNode, scope: Scope, file: string, partialDepth: number): void {
    if (++this.budget.steps > MAX_CHECK_STEPS) throw new CheckBudgetSpent();
    switch (node.type) {
      case "text":
        return;
      case "value": {
        const field = this.resolved(file, node.at, node.path, scope);
        const advice = field ? printAdvice(field, pathText(node.path)) : null;
        if (field && advice !== null) this.fail(file, node.at, `"${pathText(node.path)}" is ${describe(field)}, not something to print.${advice}`);
        return;
      }
      case "helper":
        return this.helper(node, scope, file);
      case "if":
        this.resolved(file, node.at, node.path, scope);
        this.nodes(node.then, scope, file, partialDepth);
        return this.nodes(node.otherwise, scope, file, partialDepth);
      case "each": {
        const field = this.resolved(file, node.at, node.path, scope);
        if (field && field.type !== "list") this.fail(file, node.at, `{{#each ${pathText(node.path)}}} needs a list, and "${pathText(node.path)}" is ${describe(field)}.`);
        if (field?.type === "list") this.nodes(node.body, { scopes: [...scope.scopes, field.item], inLoop: true }, file, partialDepth);
        return this.nodes(node.otherwise, scope, file, partialDepth);
      }
      case "partial":
        return this.partial(node.name, node.at, scope, file, partialDepth);
    }
  }

  private partial(name: string, at: SourcePosition, scope: Scope, file: string, partialDepth: number): void {
    if (name.startsWith(KAKU_PART_PREFIX)) {
      const part = name.slice(KAKU_PART_PREFIX.length);
      if (!(KAKU_PARTS as readonly string[]).includes(part)) {
        const nearest = this.hasRoom() ? nearestName(part, KAKU_PARTS) : null;
        this.fail(file, at, `Kaku has no part "${name}".${nearest ? ` Did you mean "kaku/${nearest}"?` : ""} The parts are ${KAKU_PARTS.map((known) => `kaku/${known}`).join(", ")}.`);
      }
      return;
    }
    // Own keys only: a partial named "constructor" would otherwise find Object.prototype's function.
    const partial = Object.hasOwn(this.context.partials, name) ? this.context.partials[name] : undefined;
    if (!partial) {
      const nearest = this.hasRoom() ? nearestName(name, Object.keys(this.context.partials)) : null;
      this.fail(file, at, `There is no partial "${name}" in templates/partials.${nearest ? ` Did you mean "${nearest}"?` : ""}`);
      return;
    }
    if (partialDepth >= MAX_PARTIAL_DEPTH) {
      this.fail(file, at, `Partials are placed more than ${MAX_PARTIAL_DEPTH} deep; a partial that places itself, directly or through another, never ends.`);
      return;
    }
    this.nodes(partial.nodes, scope, partial.file, partialDepth + 1);
  }

  private argument(file: string, at: SourcePosition, argument: HelperArgument | undefined, scope: Scope): FieldSchema | string | number | null {
    if (!argument) return null;
    if (argument.kind === "literal") return argument.value;
    return this.resolved(file, at, argument, scope);
  }

  private helper(node: Extract<TemplateNode, { type: "helper" }>, scope: Scope, file: string): void {
    const { at, args, name } = node;
    // Each value a helper is given is resolved, so each counts as a step; a helper with thousands of
    // values, placed through a partial many times over, would otherwise run outside the budget.
    this.budget.steps += args.length;
    if (this.budget.steps > MAX_CHECK_STEPS) throw new CheckBudgetSpent();
    const values = args.map((argument) => this.argument(file, at, argument, scope));
    const isField = (value: unknown, types: readonly string[]) => typeof value === "object" && value !== null && types.includes((value as FieldSchema).type);
    const count = (expected: number): boolean => {
      if (args.length === expected) return true;
      this.fail(file, at, `The ${name} helper takes ${expected} value${expected === 1 ? "" : "s"}; it was given ${args.length}.`);
      return false;
    };
    switch (name) {
      case "date":
        if (args.length < 1 || args.length > 2) return this.fail(file, at, 'The date helper takes a date and, optionally, a form, as in {{date entry.publishedAt "short"}}.');
        if (values[0] !== null && !isField(values[0], ["date", "text"])) this.fail(file, at, "The date helper's first value must be a date, such as entry.publishedAt.");
        if (args.length === 2 && !(typeof values[1] === "string" && (DATE_FORMS as readonly string[]).includes(values[1]))) this.fail(file, at, `The date helper's form is one of ${DATE_FORMS.map((form) => `"${form}"`).join(", ")}.`);
        return;
      case "asset":
        if (!count(1)) return;
        if (typeof values[0] !== "string") return this.fail(file, at, 'The asset helper takes a file name in quotes, as in {{asset "images/logo.png"}}.');
        if (!this.context.assets.has(values[0])) {
          const nearest = this.hasRoom() ? nearestName(values[0], this.context.assets) : null;
          this.fail(file, at, `There is no file assets/${values[0]}.${nearest ? ` Did you mean "${nearest}"?` : ""}`);
        }
        return;
      case "first-letter":
        if (count(1) && values[0] !== null && !isField(values[0], ["text"])) this.fail(file, at, "The first-letter helper takes a text value, such as entry.title.");
        return;
      case "plural":
        if (!count(3)) return;
        if (values[0] !== null && !isField(values[0], ["number"])) this.fail(file, at, "The plural helper's first value must be a number, such as list.total.");
        if (typeof values[1] !== "string" || typeof values[2] !== "string") this.fail(file, at, 'The plural helper takes a number and two words in quotes, as in {{plural list.total "post" "posts"}}.');
        return;
    }
  }
}

/** Every mistake in one template, read as the page `schema` describes. Empty when there are none. */
export function checkTemplate(template: ParsedTemplate, schema: ObjectSchema, context: CheckContext): TemplateError[] {
  const checker = new Checker(context);
  try {
    checker.nodes(template.nodes, { scopes: [schema], inLoop: false }, template.file, 0);
  } catch (error) {
    if (!(error instanceof CheckBudgetSpent)) throw error;
    if (checker.budget.spentReported) return checker.errors;
    checker.budget.spentReported = true;
    return [...checker.errors, new TemplateError(template.file, null, `Checking the theme's templates reads more than ${MAX_CHECK_STEPS} placeholders and blocks, counting each partial every time it is placed; place partials fewer times.`)];
  }
  return checker.moreErrors === 0 ? checker.errors : [...checker.errors, new TemplateError(template.file, null, `and ${checker.moreErrors} more problems like these.`)];
}

/** One schema for a template that serves several pages: a field missing from any of them may be empty. */
export function mergedSchema(schemas: readonly ObjectSchema[]): ObjectSchema {
  const [first, ...rest] = schemas;
  if (!first || rest.length === 0) return first ?? { type: "object", about: "", fields: {} };
  const names = new Set(schemas.flatMap((schema) => Object.keys(schema.fields)));
  const fields: Record<string, FieldSchema> = {};
  for (const name of names) {
    const found = schemas.map((schema) => schema.fields[name]);
    const field = found.find((candidate) => candidate !== undefined) as FieldSchema;
    fields[name] = found.every((candidate) => candidate !== undefined) ? field : { ...field, optional: true };
  }
  return { ...first, fields };
}
