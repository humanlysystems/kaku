// The writing surface: a ProseMirror view over the body's schema (src/content/body.ts), with the bubble
// and the + menu. What is typed is what is kept: no character turns into formatting.

import { baseKeymap, chainCommands, exitCode, toggleMark } from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { history, redo, undo } from "prosemirror-history";
import { ellipsis, InputRule, inputRules, smartQuotes } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { type Node as ProseNode, type NodeType, Slice } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { type Command, EditorState, NodeSelection, type Plugin, Selection, TextSelection } from "prosemirror-state";
import { EditorView, type NodeView } from "prosemirror-view";
import { bodyFromText, PASTED_STYLE, readBody, storedBody } from "../../../src/content/body";
import { videoLink } from "../../../src/lib/video-links";
import { bubbleFor, bubblePlugin } from "./editor-bubble";
import { codeBlockView, codePlugin } from "./editor-code";
import { galleryView } from "./editor-gallery";
import { type InsertSources, insertFor, insertPlugin } from "./editor-insert";
import { bodySchema, MARKS, NODES } from "./editor-document";
import { h } from "../dom";

/** Curly quotes, an ellipsis for three dots, and a link for a web address once the space after it is typed. */
function typingRules(): Plugin {
  return inputRules({
    rules: [
      ...smartQuotes,
      ellipsis,
      new InputRule(/(?:^|\s)(https?:\/\/\S*[^\s.,;:!?'’”)\]])\s$/, (state, match, _start, end) => {
        const address = match[1]!;
        const from = end - address.length;
        // An address that is linked already keeps the link its writer gave it.
        if (state.doc.rangeHasMark(from, end, MARKS.link)) return null;
        return state.tr.addMark(from, end, MARKS.link.create({ href: address })).insertText(" ", end);
      }),
    ],
  });
}

/** Enter after a video address on a line of its own puts the video there. */
const embedOnEnter: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const line = $from.parent;
  if (!empty || line.type !== NODES.paragraph || $from.parentOffset !== line.content.size || !videoLink(line.textContent)) return false;
  const start = $from.before();
  if (dispatch) {
    const tr = state.tr.replaceWith(start, $from.after(), [NODES.embed.create({ url: line.textContent.trim() }), NODES.paragraph.create()]);
    dispatch(tr.setSelection(Selection.near(tr.doc.resolve(start + 1))).scrollIntoView());
  }
  return true;
};

const isCell = (type: NodeType): boolean => type === NODES.table_cell || type === NODES.table_header;

/** Moves to the next or previous cell of a table. Tab in the last cell adds a row, as in a word processor. */
const toCell = (step: 1 | -1): Command => (state, dispatch) => {
  const { $from } = state.selection;
  let depth = $from.depth;
  while (depth > 0 && $from.node(depth).type !== NODES.table) depth--;
  if (depth === 0) return false;
  const table = $from.node(depth);
  const tableStart = $from.start(depth);
  const cells: number[] = [];
  table.descendants((node, position) => {
    if (isCell(node.type)) cells.push(tableStart + position);
    return node.type === NODES.table_row;
  });
  const next = cells.indexOf($from.before(depth + 2)) + step;
  if (next < 0) return true;
  const tr = state.tr;
  if (next === cells.length) {
    const columns = table.lastChild!.childCount;
    tr.insert(tableStart + table.content.size, NODES.table_row.create(null, Array.from({ length: columns }, () => NODES.table_cell.createAndFill()!)));
  }
  // A new row starts where the table's content ended.
  const target = cells[next] ?? tableStart + table.content.size + 1;
  dispatch?.(tr.setSelection(TextSelection.near(tr.doc.resolve(target + 1))).scrollIntoView());
  return true;
};

/** Move the caret out of a selected block without deleting it or moving focus to the editor. */
function clearBlockSelection(view: EditorView, target?: Node): boolean {
  const { selection } = view.state;
  if (!(selection instanceof NodeSelection) || (target && view.nodeDOM(selection.from)?.contains(target))) return false;
  view.dispatch(view.state.tr.setSelection(Selection.near(selection.$to)));
  return true;
}

const closePanels = (view: EditorView): boolean => Boolean(bubbleFor(view)?.close() || insertFor(view)?.close() || clearBlockSelection(view));

function editorKeymap(): Plugin {
  const hardBreak = chainCommands(exitCode, (state, dispatch) => {
    dispatch?.(state.tr.replaceSelectionWith(NODES.hard_break.create()).scrollIntoView());
    return true;
  });
  return keymap({
    // ProseMirror consumes Escape before the document-level shortcuts run.
    Escape: (_state, _dispatch, view) => !!view && closePanels(view),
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
    Enter: chainCommands(embedOnEnter, splitListItem(NODES.list_item)),
    // The list shortcuts of Google Docs.
    "Mod-Shift-7": wrapInList(NODES.ordered_list),
    "Mod-Shift-8": wrapInList(NODES.bullet_list),
    Tab: toCell(1),
    "Shift-Tab": toCell(-1),
    "Mod-[": liftListItem(NODES.list_item),
    "Mod-]": sinkListItem(NODES.list_item),
  });
}

/**
 * Draws an image with its caption under it, typed in place. Every image shows the field, so a first
 * caption can be added.
 */
function imageView(node: ProseNode, view: EditorView, getPos: () => number | undefined): NodeView {
  let shown = node;
  const image = h("img", {});
  const caption = h("textarea", { class: "ed-caption", rows: 1, placeholder: "Add a caption", "aria-label": "Caption" });
  const dom = h("div", { class: "ed-figure" }, image, caption);
  const draw = () => {
    image.src = shown.attrs.src as string;
    image.alt = shown.attrs.alt as string;
    const text = shown.attrs.caption as string;
    if (caption.value !== text) caption.value = text;
  };
  caption.addEventListener("input", () => {
    const position = getPos();
    // A caption is one line, so pasted line breaks become spaces.
    const text = caption.value.replace(/\s*\n\s*/g, " ");
    if (position !== undefined) view.dispatch(view.state.tr.setNodeMarkup(position, null, { ...shown.attrs, caption: text }));
  });
  caption.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const position = getPos();
    if (position !== undefined) {
      const after = position + shown.nodeSize;
      const tr = view.state.tr;
      // Writing goes on under the image, on a new line when the image ends the text.
      if (!view.state.doc.nodeAt(after)?.isTextblock) tr.insert(after, NODES.paragraph.create());
      view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(after + 1))));
    }
    view.focus();
  });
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

/** Plain text as pasted content: paragraphs, line breaks and links, and nothing else. */
const textSlice = (text: string): Slice => Slice.maxOpen(bodyFromText(text).content);

export interface ProseEditor {
  view: EditorView;
  /** The body as it is stored. */
  body(): string;
  /** Replaces the whole body, for restoring a revision or taking someone else's version. */
  load(body: string): void;
  /** The non-empty h2 headings, which the site's contents list is built from (src/render/body.ts). */
  topHeadingCount(): number;
  /** Puts plain text in at the cursor, as a paste would, for Write with AI's Use this. */
  insertText(text: string): void;
  /** Closes the bubble or the + menu; true when one was open. */
  closePanels(): boolean;
  destroy(): void;
}

export interface ProseEditorOptions {
  mount: HTMLElement;
  body: string;
  label: string;
  sources: InsertSources;
  onChange: () => void;
}

/** The cursor starts in the first line of text: by default a post that opens with a photo has that photo selected, and typing replaces it. */
function newState(body: string, plugins: Plugin[]): EditorState {
  const doc = readBody(body);
  return EditorState.create({ schema: bodySchema, doc, selection: Selection.findFrom(doc.resolve(0), 1, true) ?? undefined, plugins });
}

export function createProseEditor(options: ProseEditorOptions): ProseEditor {
  const plugins = [typingRules(), editorKeymap(), keymap(baseKeymap), history(), dropCursor({ class: "ed-drop", color: false }), gapCursor(), bubblePlugin(), insertPlugin(options.sources), codePlugin()];
  const view: EditorView = new EditorView(options.mount, {
    state: newState(options.body, plugins),
    attributes: { class: "ed-prose", role: "textbox", "aria-multiline": "true", "aria-label": options.label, spellcheck: "true" },
    nodeViews: { image: imageView, gallery: galleryView(options.sources), code_block: codeBlockView },
    transformPastedHTML: (html) => html.replace(/<[^>]*>/g, (tag) => tag.replace(/\sstyle=/gi, ` ${PASTED_STYLE}=`)),
    clipboardTextParser: textSlice,
    dispatchTransaction(transaction) {
      view.updateState(view.state.apply(transaction));
      if (transaction.docChanged) options.onChange();
    },
  });
  // A narrow column, a font change or the video form can change the size of an open toolbar.
  const insert = insertFor(view)!;
  // Blank space and a second tap in the same paragraph need not cause a blur or a new selection.
  const dismissOutside = (event: Event) => {
    const target = event.target;
    if (!view.dom.isConnected || target === view.dom && event.type === "focusin") return;
    if (!(target instanceof Element) || target.closest("dialog") || insert.element.contains(target)) return;
    insert.drop();
    clearBlockSelection(view, target);
  };
  document.addEventListener("click", dismissOutside, true);
  document.addEventListener("focusin", dismissOutside, true);
  let frame = 0;
  const reposition = () => {
    if (view.isDestroyed || !view.dom.isConnected) return;
    insert.update();
    bubbleFor(view)?.update();
    options.mount.style.setProperty("--ed-insert-height", `${insert.element.offsetHeight}px`);
  };
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(reposition);
  });
  resize.observe(view.dom);
  resize.observe(insert.element);
  return {
    view,
    body: () => storedBody(view.state.doc),
    load: (body) => {
      view.updateState(newState(body, plugins));
      bubbleFor(view)?.dropLink();
      insertFor(view)?.drop();
    },
    topHeadingCount: () => {
      let count = 0;
      view.state.doc.descendants((node) => {
        if (node.type.name === "heading" && node.attrs.level === 2 && node.content.size > 0) count++;
      });
      return count;
    },
    insertText: (text) => view.dispatch(view.state.tr.replaceSelection(textSlice(text)).scrollIntoView()),
    closePanels: () => closePanels(view),
    destroy: () => {
      document.removeEventListener("click", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
      resize.disconnect();
      cancelAnimationFrame(frame);
      view.destroy();
    },
  };
}
