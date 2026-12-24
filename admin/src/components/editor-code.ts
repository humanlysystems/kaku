// Code blocks in the post editor (EditorCodeLanguage mockup): a language menu on the block's top edge
// while the cursor is in it, and the same colours the site draws. The highlighter is the one the site
// build uses (src/render/code.ts); it loads on its own the first time a block names a language, so an
// editor without coloured code never downloads it.

import type { Node as ProseNode } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView, type NodeView } from "prosemirror-view";
import { CODE_LANGUAGES, colourAllowance } from "../../../src/content/code-languages";
import type { CodeToken } from "../../../src/render/code";
import { NODES } from "./editor-document";
import { h } from "../dom";

const { code_block: codeBlock } = NODES;

type Colourer = (code: string, language: string) => CodeToken[];

/** The menu's choices: none first, then the languages by the name a writer knows them by. */
const LANGUAGE_CHOICES = [{ id: "", label: "Plain text" }, ...[...CODE_LANGUAGES].sort((a, b) => a.label.localeCompare(b.label))];

/** A code block with its language menu. The menu is drawn always and shown by CSS only while the block holds the cursor. */
export function codeBlockView(node: ProseNode, view: EditorView, getPos: () => number | undefined): NodeView {
  const code = h("code");
  const menu = h("select", { class: "ed-code-lang", "aria-label": "Code language", contenteditable: "false" }, ...LANGUAGE_CHOICES.map(({ id, label }) => h("option", { value: id }, label)));
  const dom = h("div", { class: "ed-code" }, h("pre", {}, code), menu);
  const show = (current: ProseNode): void => {
    menu.value = current.attrs.language as string;
    code.className = current.attrs.language ? "hljs" : "";
  };
  show(node);
  menu.addEventListener("change", () => {
    const position = getPos();
    if (position === undefined) return;
    view.dispatch(view.state.tr.setNodeAttribute(position, "language", menu.value));
    view.focus();
  });
  return {
    dom,
    contentDOM: code,
    update: (next) => {
      if (next.type !== codeBlock) return false;
      show(next);
      return true;
    },
    // The menu handles its own clicks and keys; ProseMirror keeps the code's text.
    stopEvent: (event) => event.target === menu,
    ignoreMutation: (mutation) => mutation.target === menu || menu.contains(mutation.target),
  };
}

interface CodeState {
  colour: Colourer | null;
  decorations: DecorationSet;
}

const codeKey = new PluginKey<CodeState>("code");

/** Coloured stretches are kept per block node: a node that did not change is the same object, so only edited blocks are coloured again. */
const tokenCache = new WeakMap<ProseNode, CodeToken[]>();

function decorationsFor(state: EditorState, colour: Colourer | null): DecorationSet {
  const decorations: Decoration[] = [];
  const { $from } = state.selection;
  // The same allowance as the site, so the editor never freezes on code the site shows in one colour.
  const mayColour = colourAllowance();
  state.doc.descendants((node, position) => {
    if (node.type !== codeBlock) return true;
    if ($from.parent === node) decorations.push(Decoration.node(position, position + node.nodeSize, { class: "ed-code-here" }));
    const language = node.attrs.language as string;
    if (colour && language && mayColour(node.textContent.length)) {
      let tokens = tokenCache.get(node);
      if (!tokens) tokenCache.set(node, (tokens = colour(node.textContent, language)));
      for (const token of tokens) decorations.push(Decoration.inline(position + 1 + token.from, position + 1 + token.to, { class: token.className }));
    }
    return false;
  });
  return DecorationSet.create(state.doc, decorations);
}

const namesLanguage = (doc: ProseNode): boolean => {
  let found = false;
  doc.descendants((node) => {
    if (node.type === codeBlock && node.attrs.language) found = true;
    return !found;
  });
  return found;
};

/** Marks the block that holds the cursor and colours code that names a language. */
export function codePlugin(): Plugin<CodeState> {
  let loading: Promise<void> | null = null;
  // Kept outside the state: load() after a revision restore builds a new state from these plugins,
  // and that state starts with the highlighter that is already loaded rather than without one.
  let loadedColour: Colourer | null = null;
  return new Plugin<CodeState>({
    key: codeKey,
    state: {
      init: (_config, state) => ({ colour: loadedColour, decorations: decorationsFor(state, loadedColour) }),
      apply: (transaction, previous, _old, state) => {
        const colour = (transaction.getMeta(codeKey) as Colourer | undefined) ?? previous.colour;
        return transaction.docChanged || transaction.selectionSet || colour !== previous.colour ? { colour, decorations: decorationsFor(state, colour) } : previous;
      },
    },
    props: { decorations: (state) => codeKey.getState(state)?.decorations },
    view: (editorView) => {
      const loadWhenNeeded = (view: EditorView): void => {
        if (loading || !namesLanguage(view.state.doc)) return;
        loading = import("../../../src/render/code")
          .then(({ codeTokens }) => {
            loadedColour = codeTokens;
            if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(codeKey, codeTokens));
          })
          .catch(() => {
            // Without the highlighter the code stays readable in one colour; the next language change tries again.
            loading = null;
          });
      };
      loadWhenNeeded(editorView);
      return { update: loadWhenNeeded };
    },
  });
}
