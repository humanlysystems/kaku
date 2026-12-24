// Mistakes in a theme, reported with the file, line and column so an author can find them.

import type { SourcePosition } from "./types";

export class TemplateError extends Error {
  constructor(
    readonly file: string,
    readonly at: SourcePosition | null,
    readonly reason: string,
  ) {
    super(at ? `${file}:${at.line}:${at.column}: ${reason}` : `${file}: ${reason}`);
    this.name = "TemplateError";
  }
}

/** A page that broke a render limit (output size, steps, partial depth). The site version is not built. */
export class TemplateRenderError extends Error {
  constructor(readonly file: string, reason: string) {
    super(`${file}: ${reason}`);
    this.name = "TemplateRenderError";
  }
}

/** Line and column of each character, counted once per file. */
export class LineMap {
  private readonly starts: number[] = [0];

  constructor(source: string) {
    for (let index = 0; index < source.length; index++) if (source.charCodeAt(index) === 10) this.starts.push(index + 1);
  }

  at(offset: number): SourcePosition {
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((this.starts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: offset - (this.starts[low] ?? 0) + 1 };
  }
}

/** Longest name a "Did you mean" suggestion is worked out for. */
const MAX_SUGGESTED_NAME = 64;

/** Edit distance between two names, for "Did you mean" suggestions. */
function distance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row++) {
    const current = [row];
    for (let column = 1; column <= right.length; column++) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      current[column] = Math.min((current[column - 1] ?? 0) + 1, (previous[column] ?? 0) + 1, (previous[column - 1] ?? 0) + cost);
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

/** The known name closest to `name`, or null when none is close enough to be what the author meant. */
export function nearestName(name: string, known: Iterable<string>): string | null {
  // A suggestion costs name length times candidate length, so long names get none, and a candidate whose
  // length alone puts it past the limit is skipped before the distance is worked out.
  if (name.length > MAX_SUGGESTED_NAME) return null;
  const limit = Math.max(2, Math.floor(name.length / 3));
  let best: { name: string; distance: number } | null = null;
  for (const candidate of known) {
    if (Math.abs(candidate.length - name.length) > limit) continue;
    const score = distance(name.toLowerCase(), candidate.toLowerCase());
    if (score <= limit && (!best || score < best.distance)) best = { name: candidate, distance: score };
  }
  return best?.name ?? null;
}
