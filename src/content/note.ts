// A note's body (docs/design.md, "Notes"): a document of the body schema that holds only paragraphs
// with bold, italic and links, one quote with an optional source line, and one code snippet, in at
// most NOTE_LIMITS.chars characters. The admin's note box and the server both count with noteLength
// and check with noteProblem, so the counter the author sees is the limit the server enforces.
// It runs in the Worker and in the admin, so nothing here touches the DOM.

import { Fragment, type Node, Schema, Slice } from "prosemirror-model";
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

/**
 * The pieces a note is counted in: each block of text with its line breaks, and a quote's source line.
 * Empty blocks and the spaces around a source stay in, so every break and character the author typed
 * counts; otherwise a short note padded with empty paragraphs would pass the limit and still be long.
 */
function noteBlocks(doc: Node): string[] {
  const blocks: string[] = [];
  doc.forEach((block) => {
    if (block.type.name === "blockquote") {
      block.forEach((paragraph) => void blocks.push(lineText(paragraph)));
      const source = String(block.attrs.source ?? "");
      if (source) blocks.push(source);
    } else blocks.push(lineText(block));
  });
  return blocks;
}

/** True when the note holds no text at all: only empty lines, which publish as nothing. */
export const noteIsEmpty = (doc: Node): boolean => noteBlocks(doc).every((text) => text === "");

/** The note's length: every character, code included, plus one for each break between blocks. */
export function noteLength(doc: Node): number {
  const blocks = noteBlocks(doc);
  return blocks.reduce((total, text) => total + characters(text), 0) + Math.max(0, blocks.length - 1);
}

/** The note as one line of plain text: what the Notes screen searches, with no marks or document words in it. */
export const noteText = (doc: Node): string => normalisedText(noteBlocks(doc).join(" "));

/** Text with every run of spaces and line breaks as one space, as noteText stores it and a search asks for it. */
export const normalisedText = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The note as one line of plain text, cut to `max` characters, for the admin list, feeds and link previews. */
export function noteLabel(doc: Node, max: number = NOTE_LIMITS.labelChars): string {
  const text = noteText(doc);
  const shown = Array.from(text);
  return shown.length <= max ? text : `${shown.slice(0, max - 1).join("").trimEnd()}…`;
}

/** The columns of `entries` that entryTitle reads; only a note's body is needed. */
export const TITLE_COLUMNS_SQL = "type, title, CASE WHEN type = 'note' THEN body_json END AS body_json";

/** The same columns from a publication `p`, the frozen copy of an entry. */
export const FROZEN_TITLE_COLUMNS_SQL = "json_extract(p.data_json, '$.type') AS type, json_extract(p.data_json, '$.title') AS title, CASE WHEN json_extract(p.data_json, '$.type') = 'note' THEN json_extract(p.data_json, '$.body_json') END AS body_json";

/** What the admin calls an entry: its title, or for a note, which has none, its text as the Notes list shows it. */
export const entryTitle = (row: { type: string; title: string | null; body_json: string | null }): string => (row.type !== "note" ? (row.title ?? "") : row.body_json?.trim() ? noteLabel(readBody(row.body_json)) : "");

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

/** How many quotes and code snippets `doc` holds at its top level, leaving out the range from..to. */
function quotesAndSnippets(doc: Node, from = -1, to = -1): { quotes: number; snippets: number } {
  const held = { quotes: 0, snippets: 0 };
  doc.forEach((block, offset) => {
    // A block whose text the range covers is being replaced, so it does not count as staying.
    const inside = block.type.name === "blockquote" ? 2 : 1;
    if (from <= offset + inside && to >= offset + block.nodeSize - inside) return;
    if (block.type.name === "blockquote") held.quotes++;
    if (block.type.name === "code_block") held.snippets++;
  });
  return held;
}

/** A code block's text as a paragraph, its lines kept apart by line breaks. */
function snippetAsParagraph(block: Node): Node {
  const lines = block.textContent.split("\n");
  const content = lines.flatMap((line, index) => [...(index ? [noteSchema.nodes.hard_break.create()] : []), ...(line ? [noteSchema.text(line)] : [])]);
  return noteSchema.nodes.paragraph.create(null, content);
}

/**
 * A pasted slice fitted to the one-quote, one-snippet rule, given the note it lands in and the range
 * it replaces. A quote or snippet beyond the one the note may hold comes in as plain text, so the
 * words arrive and the note stays one the server accepts.
 */
export function fitPastedNote(slice: Slice, doc: Node, from: number, to: number): Slice {
  const held = quotesAndSnippets(doc, from, to);
  let changed = false;
  const blocks: Node[] = [];
  slice.content.forEach((block) => {
    if (block.type.name === "blockquote" && held.quotes++ > 0) {
      changed = true;
      block.forEach((paragraph) => void blocks.push(paragraph));
      const source = String(block.attrs.source ?? "");
      if (source) blocks.push(noteSchema.nodes.paragraph.create(null, noteSchema.text(source)));
    } else if (block.type.name === "code_block" && held.snippets++ > 0) {
      changed = true;
      blocks.push(snippetAsParagraph(block));
    } else blocks.push(block);
  });
  // A changed slice is inserted as whole blocks: the open depth of the original no longer fits it.
  return changed ? new Slice(Fragment.from(blocks), 0, 0) : slice;
}

/** True when `after` holds a second quote or snippet that `before` did not, which an edit must not add. */
export function addsSecondQuoteOrSnippet(before: Node, after: Node): boolean {
  const was = quotesAndSnippets(before);
  const now = quotesAndSnippets(after);
  return (now.quotes > 1 && now.quotes > was.quotes) || (now.snippets > 1 && now.snippets > was.snippets);
}
