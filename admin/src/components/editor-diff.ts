// Compares two versions of an entry's text for the Revisions and compare screens. Blocks are matched
// first; a block that changed is then compared word by word, which is what the mockups mark with
// inserted and struck-out text. No DOM code here.

import { type TextBlock, textBlocks } from "./editor-markdown";

export interface WordChange {
  kind: "same" | "added" | "removed";
  text: string;
}

export type BlockChange =
  | { kind: "same"; block: TextBlock }
  | { kind: "changed"; block: TextBlock; words: WordChange[] }
  | { kind: "added"; block: TextBlock }
  | { kind: "removed"; block: TextBlock };

/** Above this many cells the word table is too big to build quickly; the block is then shown whole. */
const MAX_TABLE_CELLS = 2_000_000;

/** Longest-common-subsequence pairs of two lists, as index pairs in order. */
function commonPairs<T>(before: T[], after: T[], same: (a: T, b: T) => boolean): [number, number][] {
  const rows = before.length + 1;
  const columns = after.length + 1;
  const lengths = new Uint32Array(rows * columns);
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lengths[i * columns + j] = same(before[i]!, after[j]!) ? lengths[(i + 1) * columns + j + 1]! + 1 : Math.max(lengths[(i + 1) * columns + j]!, lengths[i * columns + j + 1]!);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (same(before[i]!, after[j]!)) pairs.push([i++, j++]);
    else if (lengths[(i + 1) * columns + j]! >= lengths[i * columns + j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/** Words with the spaces after them, so spaces alone never count as text both versions share. */
const words = (text: string): string[] => text.match(/\s*\S+\s*/g) ?? [];

/** Below this share of unchanged text, a block reads better as wholly replaced than as a patchwork. */
const MIN_SHARED_SHARE = 0.4;

const wholeReplacement = (before: string, after: string): WordChange[] =>
  [
    { kind: "removed", text: before },
    { kind: "added", text: after },
  ].filter((change) => change.text) as WordChange[];

/** Word changes that turn `before` into `after`; neighbouring words of one kind are joined. */
export function diffWords(before: string, after: string): WordChange[] {
  const a = words(before);
  const b = words(after);
  if ((a.length + 1) * (b.length + 1) > MAX_TABLE_CELLS) return wholeReplacement(before, after);
  const changes: WordChange[] = [];
  const push = (kind: WordChange["kind"], text: string) => {
    const last = changes[changes.length - 1];
    if (last?.kind === kind) last.text += text;
    else changes.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  for (const [pairA, pairB] of [...commonPairs(a, b, (x, y) => x === y), [a.length, b.length] as [number, number]]) {
    while (i < pairA) push("removed", a[i++]!);
    while (j < pairB) push("added", b[j++]!);
    if (pairA < a.length) push("same", a[i++]!), j++;
  }
  const shared = changes.reduce((sum, change) => sum + (change.kind === "same" ? change.text.length : 0), 0);
  return shared < MIN_SHARED_SHARE * Math.max(before.length, after.length) ? wholeReplacement(before, after) : changes;
}

/** Block-level changes from `before` to `after`, with changed blocks compared word by word. */
export function diffBlocks(before: TextBlock[], after: TextBlock[]): BlockChange[] {
  const changes: BlockChange[] = [];
  let i = 0;
  let j = 0;
  const flushGap = (endA: number, endB: number) => {
    // Inside a gap, blocks of the same kind at the same place are treated as edits of each other.
    while (i < endA && j < endB && before[i]!.kind === after[j]!.kind) {
      changes.push({ kind: "changed", block: after[j]!, words: diffWords(before[i]!.text, after[j]!.text) });
      i++, j++;
    }
    while (i < endA) changes.push({ kind: "removed", block: before[i++]! });
    while (j < endB) changes.push({ kind: "added", block: after[j++]! });
  };
  for (const [pairA, pairB] of commonPairs(before, after, (x, y) => x.kind === y.kind && x.text === y.text)) {
    flushGap(pairA, pairB);
    changes.push({ kind: "same", block: after[j]! });
    i++, j++;
  }
  flushGap(before.length, after.length);
  return changes;
}

/** The changes between two Markdown bodies. */
export const diffBodies = (before: string, after: string): BlockChange[] => diffBlocks(textBlocks(before), textBlocks(after));
