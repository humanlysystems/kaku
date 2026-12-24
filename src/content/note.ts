// A note's body (docs/design.md, "Notes"): a document of the body schema that holds only paragraphs
// with bold, italic and links, one quote with an optional source line, and one code snippet, in at
// most NOTE_LIMITS.chars characters. The admin's note box and the server both count with noteLength
// and check with noteProblem, so the counter the author sees is the limit the server enforces.
// It runs in the Worker and in the admin, so nothing here touches the DOM.

import { type Node, Schema } from "prosemirror-model";
import { NOTE_LIMITS } from "../config";
import { bodySchema, lineText, readBody } from "./body";

const ALLOWED_MARKS = new Set(["strong", "em", "link"]);
const TOP_LEVEL = new Set(["paragraph", "blockquote", "code_block"]);

/**
 * The note box's schema: the body schema's own node and mark specs, narrowed to what a note holds, so
 * a document written here is a body document and pasting drops everything else on the way in.
 */
const nodeSpecs = bodySchema.spec.nodes;
export const noteSchema = new Schema({
  nodes: {
    doc: { ...nodeSpecs.get("doc")!, content: "(paragraph | blockquote | code_block)+" },
    paragraph: { ...nodeSpecs.get("paragraph")!, content: "(text | hard_break)*" },
    blockquote: { ...nodeSpecs.get("blockquote")!, content: "paragraph+" },
    code_block: nodeSpecs.get("code_block")!,
    text: nodeSpecs.get("text")!,
    hard_break: nodeSpecs.get("hard_break")!,
  },
  marks: { link: bodySchema.spec.marks.get("link")!, em: bodySchema.spec.marks.get("em")!, strong: bodySchema.spec.marks.get("strong")! },
});

/**
 * A stored note body read into the note box's schema. A body this schema cannot hold, which the
 * server never stores for a note, opens as an empty note rather than failing.
 */
export function readNote(stored: string): Node {
  const empty = noteSchema.topNodeType.createAndFill()!;
  if (!stored.trim()) return empty;
  try {
    return noteSchema.nodeFromJSON(readBody(stored).toJSON());
  } catch {
    return empty;
  }
}

/** Characters as a reader counts them: an emoji or an accented letter is one, whatever its UTF-16 length. */
const characters = (text: string): number => Array.from(text).length;

/** The pieces a note is counted in: each block of text with its line breaks, and a quote's source line. */
function noteBlocks(doc: Node): string[] {
  const blocks: string[] = [];
  doc.forEach((block) => {
    if (block.type.name === "blockquote") {
      block.forEach((paragraph) => void blocks.push(lineText(paragraph)));
      const source = String(block.attrs.source ?? "").trim();
      if (source) blocks.push(source);
    } else blocks.push(lineText(block));
  });
  // An empty line is not drawn on the site, so it is not counted either.
  return blocks.filter((text) => text !== "");
}

/** The note's length: every character, code included, plus one for each break between blocks. */
export function noteLength(doc: Node): number {
  const blocks = noteBlocks(doc);
  return blocks.reduce((total, text) => total + characters(text), 0) + Math.max(0, blocks.length - 1);
}

/** The note as one line of plain text, cut to `max` characters, for the admin list, feeds and link previews. */
export function noteLabel(doc: Node, max: number = NOTE_LIMITS.labelChars): string {
  const text = noteBlocks(doc).join(" ").replace(/\s+/g, " ").trim();
  const shown = Array.from(text);
  return shown.length <= max ? text : `${shown.slice(0, max - 1).join("").trimEnd()}…`;
}

/** What makes `doc` something a note cannot hold, in words for the author; null when it is a note. */
export function noteProblem(doc: Node): string | null {
  let quotes = 0;
  let snippets = 0;
  let problem: string | null = null;
  doc.forEach((block) => {
    if (!TOP_LEVEL.has(block.type.name)) problem ??= "A note holds text, one quote and one code snippet: no photos, videos, galleries, embeds, tables, lists or headings.";
    if (block.type.name === "blockquote") {
      quotes++;
      block.forEach((child) => void (child.type.name !== "paragraph" && (problem ??= "A note's quote holds text only.")));
    }
    if (block.type.name === "code_block") snippets++;
  });
  if (problem) return problem;
  if (quotes > 1) return "A note holds one quote.";
  if (snippets > 1) return "A note holds one code snippet.";
  doc.descendants((node) => {
    if (node.marks.some((mark) => !ALLOWED_MARKS.has(mark.type.name))) problem ??= "A note's text can be bold, italic or a link, and nothing else.";
    return true;
  });
  if (problem) return problem;
  const over = noteLength(doc) - NOTE_LIMITS.chars;
  return over > 0 ? overLimitMessage(over) : null;
}

/** The NotesOverLimit mockup's message. */
export const overLimitMessage = (over: number): string => `A note can be up to ${NOTE_LIMITS.chars} characters. Shorten this one by ${over} ${over === 1 ? "character" : "characters"} to publish or save it.`;
