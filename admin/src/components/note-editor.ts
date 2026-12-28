// The note box's writing surface (Notes, NotesWriting and NotesOverLimit mockups): a ProseMirror view
// over the note schema (src/content/note.ts) with its toolbar of Bold, Italic, Link, Quote with
// source and Code snippet. It counts as the server counts, so the counter and the limit agree.

import { baseKeymap, chainCommands, exitCode, lift, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import type { MarkType, Node as ProseNode } from "prosemirror-model";
import { type Command, EditorState, Plugin, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView, type NodeView } from "prosemirror-view";
import { NOTE_LIMITS } from "../../../src/config";
import { storedBody } from "../../../src/content/body";
import { addsSecondQuoteOrSnippet, fitPastedNote, noteIsEmpty, noteLength, noteProblem, noteSchema, readNote } from "../../../src/content/note";
import { h, s, uid } from "../dom";
import { forgetField, markUnsent } from "../idle";
import { cleanLink } from "./editor-bubble";

const { strong, em, link } = noteSchema.marks;
const { paragraph, blockquote, code_block: codeBlock, hard_break: hardBreak } = noteSchema.nodes;

const characters = (text: string): number => Array.from(text).length;

/** True when the cursor sits inside a block of `type`. */
function within(state: EditorState, type: typeof blockquote): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).type === type) return true;
  return false;
}

const holds = (doc: ProseNode, type: typeof blockquote): boolean => {
  let found = false;
  doc.forEach((block) => void (found ||= block.type === type));
  return found;
};

function markActive(state: EditorState, type: MarkType): boolean {
  const { from, to, empty, $from } = state.selection;
  return empty ? Boolean(type.isInSet(state.storedMarks ?? $from.marks())) : state.doc.rangeHasMark(from, to, type);
}

/** A note holds one quote: the button wraps the line in one, or takes the line out of it. */
const toggleQuote: Command = (state, dispatch) => (within(state, blockquote) ? lift(state, dispatch) : !holds(state.doc, blockquote) && wrapIn(blockquote)(state, dispatch));

/** A note holds one snippet: the button turns the line into code, or code back into a line of text. */
const toggleSnippet: Command = (state, dispatch) =>
  state.selection.$from.parent.type === codeBlock ? setBlockType(paragraph)(state, dispatch) : !holds(state.doc, codeBlock) && !within(state, blockquote) && setBlockType(codeBlock)(state, dispatch);

/**
 * Marks the text past the limit, as NotesOverLimit shows it. It walks the note in the order
 * noteLength counts it: each line, empty ones included, one more for each break between lines, and a
 * quote's source line, as typed, after the quote.
 */
function overLimitDecorations(doc: ProseNode): DecorationSet {
  const marks: Decoration[] = [];
  let total = 0;
  let lines = 0;
  const breakBefore = () => (lines++ > 0 ? 1 : 0);
  const visitLine = (line: ProseNode, position: number) => {
    let counted = total + breakBefore();
    line.forEach((child, offset) => {
      const from = position + 1 + offset;
      const text = child.text ?? "";
      const length = child.isText ? characters(text) : 1;
      if (counted + length > NOTE_LIMITS.chars) {
        const keep = Math.max(0, NOTE_LIMITS.chars - counted);
        const skip = child.isText ? Array.from(text).slice(0, keep).join("").length : 0;
        marks.push(Decoration.inline(from + skip, from + child.nodeSize, { class: "note-over" }));
      }
      counted += length;
    });
    total = counted;
  };
  doc.forEach((block, offset) => {
    if (block.type !== blockquote) return visitLine(block, offset);
    block.forEach((line, inner) => visitLine(line, offset + 1 + inner));
    const source = String(block.attrs.source ?? "");
    if (source) total += breakBefore() + characters(source);
  });
  return DecorationSet.create(doc, marks);
}

function limitPlugin(): Plugin {
  return new Plugin({ props: { decorations: (state) => (noteLength(state.doc) > NOTE_LIMITS.chars ? overLimitDecorations(state.doc) : null) } });
}

/**
 * The one-quote, one-snippet rule while writing: a paste brings a second quote or snippet in as plain
 * text, and any other edit that would add one (a drop, say) is not applied. The Quote and Code buttons
 * are already off while the note holds one.
 */
function oneQuoteOneSnippetPlugin(): Plugin {
  return new Plugin({
    props: { transformPasted: (slice, view) => fitPastedNote(slice, view.state.doc, view.state.selection.from, view.state.selection.to) },
    filterTransaction: (transaction) => !transaction.docChanged || !addsSecondQuoteOrSnippet(transaction.before, transaction.doc),
  });
}

/** The grey "Write a note" line while the note is empty. */
function placeholderPlugin(text: string): Plugin {
  return new Plugin({
    props: {
      decorations: (state) => {
        const first = state.doc.firstChild;
        if (state.doc.childCount !== 1 || !first || first.type !== paragraph || first.content.size > 0) return null;
        return DecorationSet.create(state.doc, [Decoration.node(0, first.nodeSize, { class: "note-empty", "data-placeholder": text })]);
      },
    },
  });
}

/** A quote with its source line typed under it; an empty source leaves the quote without one. */
function quoteView(node: ProseNode, view: EditorView, getPos: () => number | undefined): NodeView {
  let shown = node;
  const contentDOM = h("blockquote", { class: "note-quote" });
  const source = h("input", { type: "text", class: "note-source", placeholder: "Source (optional)", "aria-label": "Quote source", maxlength: NOTE_LIMITS.chars });
  source.value = String(node.attrs.source ?? "");
  source.addEventListener("input", () => {
    const position = getPos();
    if (position !== undefined) view.dispatch(view.state.tr.setNodeMarkup(position, null, { ...shown.attrs, source: source.value }));
  });
  source.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const position = getPos();
    if (position === undefined) return;
    const after = position + shown.nodeSize;
    const tr = view.state.tr;
    if (!view.state.doc.nodeAt(after)) tr.insert(after, paragraph.create());
    view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(after + 1))));
    view.focus();
  });
  return {
    dom: h("figure", { class: "note-figure" }, contentDOM, source),
    contentDOM,
    update: (next) => {
      if (next.type !== shown.type) return false;
      shown = next;
      if (source.value !== next.attrs.source && document.activeElement !== source) source.value = String(next.attrs.source ?? "");
      return true;
    },
    stopEvent: (event) => event.target === source,
    ignoreMutation: (mutation) => !contentDOM.contains(mutation.target),
  };
}

export interface NoteEditor {
  element: HTMLElement;
  /** The note as it is stored. */
  body(): string;
  length(): number;
  /** True while the note holds no text, only empty lines. */
  isEmpty(): boolean;
  /** What stops the server taking the note, in noteProblem's words; null when it is a note. */
  problem(): string | null;
  load(body: string): void;
  focus(): void;
}

export interface NoteEditorOptions {
  labelId: string;
  describedBy: string;
  onChange: () => void;
}

const toolIcon = (path: string, width = 1.9) => s("svg", { width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": width, "aria-hidden": "true" }, s("path", { d: path }));

export function createNoteEditor(options: NoteEditorOptions): NoteEditor {
  const mount = h("div", { class: "note-ed-text" });
  const plugins = [
    keymap({
      "Mod-z": undo,
      "Shift-Mod-z": redo,
      "Mod-y": redo,
      "Mod-b": toggleMark(strong),
      "Mod-i": toggleMark(em),
      "Shift-Enter": chainCommands(exitCode, (state, dispatch) => (dispatch?.(state.tr.replaceSelectionWith(hardBreak.create()).scrollIntoView()), true)),
    }),
    keymap(baseKeymap),
    history(),
    limitPlugin(),
    oneQuoteOneSnippetPlugin(),
    placeholderPlugin("Write a note"),
  ];
  const stateFor = (body: string) => EditorState.create({ schema: noteSchema, doc: readNote(body), plugins });
  const view: EditorView = new EditorView(mount, {
    state: stateFor(""),
    attributes: { class: "note-prose", role: "textbox", "aria-multiline": "true", "aria-labelledby": options.labelId, "aria-describedby": options.describedBy, spellcheck: "true" },
    nodeViews: { blockquote: quoteView },
    dispatchTransaction(transaction) {
      view.updateState(view.state.apply(transaction));
      refreshTools();
      if (transaction.docChanged) options.onChange();
    },
  });

  const pressed: { button: HTMLButtonElement; active: () => boolean; enabled: () => boolean }[] = [];
  const tool = (label: string, content: Node, run: () => void, active: () => boolean, enabled: () => boolean = () => true) => {
    const button = h("button", { type: "button", class: "note-tool", "aria-label": label, title: label, "aria-pressed": "false", onmousedown: (event: MouseEvent) => event.preventDefault(), onclick: run }, content);
    pressed.push({ button, active, enabled });
    return button;
  };
  const run = (command: Command) => {
    command(view.state, view.dispatch);
    view.focus();
  };

  const linkId = uid("note-link");
  const linkInput = h("input", { id: linkId, type: "text", inputmode: "url", class: "inp note-link-input", placeholder: "Paste or type an address" });
  const linkForm = h("form", { class: "note-link", hidden: true }, h("label", { class: "vh", for: linkId }, "Link address"), linkInput, h("button", { type: "submit", class: "btn2" }, "Apply"), h("button", { type: "button", class: "btn-quiet", onclick: () => closeLink() }, "Cancel"));
  linkForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const address = cleanLink(linkInput.value);
    const { from, to } = view.state.selection;
    const tr = view.state.tr.removeMark(from, to, link);
    if (address) tr.addMark(from, to, link.create({ href: address }));
    view.dispatch(tr);
    closeLink();
  });
  linkInput.addEventListener("keydown", (event) => event.key === "Escape" && closeLink());
  // An address takes effect with Apply, so a saved note leaves it out while the form is open.
  let linkAtFirst = "";
  linkInput.addEventListener("input", () => markUnsent(linkInput, linkInput.value !== linkAtFirst));
  const dropLink = () => {
    markUnsent(linkInput, false);
    forgetField(linkInput);
    linkForm.hidden = true;
    toolbar.hidden = false;
  };
  const closeLink = () => {
    dropLink();
    view.focus();
  };
  const openLink = () => {
    if (view.state.selection.empty) return;
    const current = view.state.doc.rangeHasMark(view.state.selection.from, view.state.selection.to, link) ? link.isInSet(view.state.selection.$from.marks())?.attrs.href : "";
    linkAtFirst = String(current ?? "");
    linkInput.value = linkAtFirst;
    markUnsent(linkInput, false);
    toolbar.hidden = true;
    linkForm.hidden = false;
    linkInput.focus();
  };

  const toolbar = h(
    "div",
    { class: "note-toolbar", role: "toolbar", "aria-label": "Format" },
    tool("Bold", h("span", { class: "note-tool-bold", "aria-hidden": "true" }, "B"), () => run(toggleMark(strong)), () => markActive(view.state, strong)),
    tool("Italic", h("span", { class: "note-tool-italic", "aria-hidden": "true" }, "i"), () => run(toggleMark(em)), () => markActive(view.state, em)),
    tool("Link", toolIcon("M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"), openLink, () => markActive(view.state, link), () => !view.state.selection.empty),
    h("span", { class: "note-tool-rule", "aria-hidden": "true" }),
    tool("Quote with source", h("span", { class: "note-tool-quote", "aria-hidden": "true" }, "“"), () => run(toggleQuote), () => within(view.state, blockquote), () => toggleQuote(view.state)),
    tool("Code snippet", toolIcon("m8 7-5 5 5 5M16 7l5 5-5 5", 1.8), () => run(toggleSnippet), () => view.state.selection.$from.parent.type === codeBlock, () => toggleSnippet(view.state)),
  );
  const refreshTools = () => {
    for (const { button, active, enabled } of pressed) {
      button.setAttribute("aria-pressed", String(active()));
      button.disabled = !enabled() && !active();
    }
  };
  refreshTools();

  return {
    element: h("div", { class: "note-ed" }, mount, toolbar, linkForm),
    body: () => (noteIsEmpty(view.state.doc) && !holds(view.state.doc, blockquote) && !holds(view.state.doc, codeBlock) ? "" : storedBody(view.state.doc)),
    length: () => noteLength(view.state.doc),
    isEmpty: () => noteIsEmpty(view.state.doc),
    problem: () => noteProblem(view.state.doc),
    load: (body) => {
      view.updateState(stateFor(body));
      // An address being typed was for the note this one replaces.
      dropLink();
      refreshTools();
    },
    focus: () => view.focus(),
  };
}
