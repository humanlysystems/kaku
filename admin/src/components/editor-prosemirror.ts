// The writing surface: a ProseMirror view over the Markdown schema, with the bubble, the + menu,
// Markdown shortcuts while typing, and Markdown paste.

import { baseKeymap, chainCommands, exitCode, toggleMark } from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { history, redo, undo } from "prosemirror-history";
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { type Node as ProseNode, Slice } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import { EditorState, type Plugin, Selection } from "prosemirror-state";
import { EditorView, type NodeView } from "prosemirror-view";
import { bubbleFor, bubblePlugin } from "./editor-bubble";
import { type InsertSources, insertFor, insertPlugin } from "./editor-insert";
import { editorSchema, MARKS, NODES, parseMarkdown, serializeMarkdown, tableCells } from "./editor-markdown";
import { h } from "../dom";

const MAX_TYPED_HEADING = 3;

function markdownInputRules(): Plugin {
  return inputRules({
    rules: [
      wrappingInputRule(/^\s*>\s$/, NODES.blockquote),
      wrappingInputRule(/^(\d+)\.\s$/, NODES.ordered_list, (match) => ({ order: Number(match[1]) }), (match, node) => node.childCount + (node.attrs.order as number) === Number(match[1])),
      wrappingInputRule(/^\s*([-+*])\s$/, NODES.bullet_list),
      textblockTypeInputRule(/^```$/, NODES.code_block),
      // The title is the page's only first-level heading, so ## and ### are the two sizes offered.
      textblockTypeInputRule(new RegExp(`^(#{2,${MAX_TYPED_HEADING}})\\s$`), NODES.heading, (match) => ({ level: match[1]!.length })),
      new InputRule(/^(?:---|\*\*\*)$/, (state, _match, start, end) => {
        const $start = state.doc.resolve(start);
        if ($start.depth !== 1) return null;
        return state.tr.replaceWith($start.before(), end + 1, [NODES.horizontal_rule.create(), NODES.paragraph.create()]);
      }),
    ],
  });
}

function editorKeymap(): Plugin {
  const hardBreak = chainCommands(exitCode, (state, dispatch) => {
    dispatch?.(state.tr.replaceSelectionWith(NODES.hard_break.create()).scrollIntoView());
    return true;
  });
  return keymap({
    "Mod-z": undo,
    "Shift-Mod-z": redo,
    "Mod-y": redo,
    "Mod-b": toggleMark(MARKS.strong),
    "Mod-i": toggleMark(MARKS.em),
    "Mod-`": toggleMark(MARKS.code),
    "Mod-k": (_state, _dispatch, view) => {
      if (!view || view.state.selection.empty) return false;
      bubbleFor(view)?.toggleLink();
      return true;
    },
    "Shift-Enter": hardBreak,
    "Mod-Enter": hardBreak,
    Enter: splitListItem(NODES.list_item),
    "Mod-[": liftListItem(NODES.list_item),
    "Mod-]": sinkListItem(NODES.list_item),
  });
}

/** Draws a stored table read-only; its Markdown is kept as written. */
function tableView(node: ProseNode): NodeView {
  const cells = tableCells(node.attrs.markdown as string);
  const alignClass = (index: number) => (cells.align[index] ? `ed-align-${cells.align[index]}` : undefined);
  const dom = h(
    "div",
    { class: "ed-table", contenteditable: "false", title: "Tables are kept as written. Edit them in Markdown." },
    h(
      "table",
      {},
      h("thead", {}, h("tr", {}, cells.header.map((text, index) => h("th", { class: alignClass(index) }, text)))),
      h("tbody", {}, cells.rows.map((row) => h("tr", {}, row.map((text, index) => h("td", { class: alignClass(index) }, text))))),
    ),
  );
  return { dom };
}

/**
 * Draws an image with its caption under it. The caption is the image's Markdown title and is typed in
 * place; an image without one shows no field.
 */
function imageView(node: ProseNode, view: EditorView, getPos: () => number | undefined): NodeView {
  let shown = node;
  const image = h("img", {});
  const caption = h("textarea", { class: "ed-caption", rows: 1, "aria-label": "Caption" });
  const dom = h("span", { class: "ed-figure" }, image, caption);
  const draw = () => {
    image.src = shown.attrs.src as string;
    image.alt = (shown.attrs.alt as string | null) ?? "";
    const text = (shown.attrs.title as string | null) ?? "";
    if (caption.value !== text) caption.value = text;
    // While someone retypes a caption the emptied field stays; it goes once they leave it.
    caption.hidden = !text && document.activeElement !== caption;
  };
  caption.addEventListener("input", () => {
    const position = getPos();
    // A Markdown title is one line, so pasted line breaks become spaces.
    const title = caption.value.replace(/\s*\n\s*/g, " ");
    if (position !== undefined) view.dispatch(view.state.tr.setNodeMarkup(position, null, { ...shown.attrs, title: title || null }));
  });
  caption.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const position = getPos();
    if (position !== undefined) view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(view.state.doc.resolve(position).after()))));
    view.focus();
  });
  caption.addEventListener("blur", () => (caption.hidden = !caption.value));
  draw();
  return {
    dom,
    update: (next) => {
      if (next.type !== shown.type) return false;
      shown = next;
      draw();
      return true;
    },
    // The caption field handles its own typing, clicks and selection.
    stopEvent: (event) => event.target === caption,
    ignoreMutation: (mutation) => mutation.type !== "selection" || document.activeElement === caption,
  };
}

/** Pasted plain text is read as Markdown, so a pasted draft keeps its headings, lists and links. */
function pasteMarkdown(text: string): Slice {
  const doc = parseMarkdown(text);
  return Slice.maxOpen(doc.content);
}

export interface ProseEditor {
  view: EditorView;
  markdown(): string;
  /** Replaces the whole body, for restoring a revision or taking someone else's version. */
  load(markdown: string): void;
  /** Puts Markdown in at the cursor, as a paste would, for Write with AI's Use this. */
  insertMarkdown(markdown: string): void;
  /** Closes the bubble or the + menu; true when one was open. */
  closePanels(): boolean;
  destroy(): void;
}

export interface ProseEditorOptions {
  mount: HTMLElement;
  markdown: string;
  label: string;
  sources: InsertSources;
  onChange: () => void;
}

function newState(markdown: string, plugins: Plugin[]): EditorState {
  return EditorState.create({ schema: editorSchema, doc: parseMarkdown(markdown), plugins });
}

export function createProseEditor(options: ProseEditorOptions): ProseEditor {
  const plugins = [markdownInputRules(), editorKeymap(), keymap(baseKeymap), history(), dropCursor({ class: "ed-drop", color: false }), gapCursor(), bubblePlugin(), insertPlugin(options.sources)];
  const view: EditorView = new EditorView(options.mount, {
    state: newState(options.markdown, plugins),
    attributes: { class: "ed-prose", role: "textbox", "aria-multiline": "true", "aria-label": options.label, spellcheck: "true" },
    nodeViews: { table: tableView, image: imageView },
    clipboardTextParser: pasteMarkdown,
    dispatchTransaction(transaction) {
      view.updateState(view.state.apply(transaction));
      if (transaction.docChanged) options.onChange();
    },
  });
  return {
    view,
    markdown: () => serializeMarkdown(view.state.doc),
    load: (markdown) => view.updateState(newState(markdown, plugins)),
    insertMarkdown: (markdown) => view.dispatch(view.state.tr.replaceSelection(pasteMarkdown(markdown)).scrollIntoView()),
    closePanels: () => Boolean(bubbleFor(view)?.close()) || Boolean(insertFor(view)?.close()),
    destroy: () => view.destroy(),
  };
}
