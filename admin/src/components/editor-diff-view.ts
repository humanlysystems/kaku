// Draws compared text in the writing font, with added words underlined green and removed words
// struck out red (EditorRevisions and EditorConflict mockups).

import { type Child, h } from "../dom";
import type { BlockChange, WordChange } from "./editor-diff";
import type { TextBlock } from "./editor-markdown";

/**
 * Which changes a view shows. "both" marks additions and removals (Revisions). "before" and "after"
 * show one side of a comparison, marking only the words that side has and the other does not.
 */
export type DiffSide = "both" | "before" | "after";

export function wordNodes(changes: WordChange[], side: DiffSide): Child[] {
  return changes.map((change) => {
    if (change.kind === "same") return change.text;
    if (side === "both") return h(change.kind === "added" ? "ins" : "del", {}, change.text);
    const mine = (side === "after" && change.kind === "added") || (side === "before" && change.kind === "removed");
    return mine ? h("ins", {}, change.text) : null;
  });
}

/** One block in the element its kind reads as, holding the given content. */
export function blockElement(kind: TextBlock["kind"], content: Child[]): HTMLElement {
  switch (kind) {
    case "heading2":
      return h("h2", { class: "ed-d-h2" }, content);
    case "heading3":
      return h("h3", { class: "ed-d-h3" }, content);
    case "quote":
      return h("blockquote", { class: "ed-d-quote" }, content);
    case "code":
    case "table":
      return h("pre", { class: "ed-d-code" }, content);
    case "divider":
      return h("hr", { class: "ed-d-hr" });
    case "embed":
      return h("p", { class: "ed-d-embed" }, content);
    case "list":
      return h("p", { class: ["ed-d-p", "ed-d-lines"] }, content);
    default:
      return h("p", { class: "ed-d-p" }, content);
  }
}

/** The blocks of a comparison, for the side asked for. */
export function changeNodes(changes: BlockChange[], side: DiffSide): HTMLElement[] {
  const elements: HTMLElement[] = [];
  for (const change of changes) {
    if (change.kind === "same") elements.push(blockElement(change.block.kind, [change.block.text]));
    else if (change.kind === "changed") elements.push(blockElement(change.block.kind, wordNodes(change.words, side)));
    else {
      const isSideOnly = (change.kind === "added" && side !== "before") || (change.kind === "removed" && side !== "after");
      if (!isSideOnly) continue;
      const tag = side === "both" && change.kind === "removed" ? "del" : "ins";
      elements.push(blockElement(change.block.kind, [h(tag, {}, change.block.text)]));
    }
  }
  return elements;
}
