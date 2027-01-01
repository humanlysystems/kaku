// The formatting bubble over selected text (Editor mockup): bold, italic, link, two heading sizes and
// quote. Link swaps the buttons for an address field in the same bubble.

import { lift, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import type { MarkType } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { MARKS, NODES } from "./editor-document";
import { editorIcon } from "./editor-icons";
import { h } from "../dom";

const { strong, em, link } = MARKS;
const { heading, paragraph, blockquote, code_block: codeBlock } = NODES;

/** Space between the bubble's arrow and the selected line, in pixels. */
const BUBBLE_GAP = 12;
const BIG_HEADING = 2;
const SMALL_HEADING = 3;

function markActive(state: EditorState, type: MarkType): boolean {
  const { from, to, empty, $from } = state.selection;
  return empty ? Boolean(type.isInSet(state.storedMarks ?? $from.marks())) : state.doc.rangeHasMark(from, to, type);
}

const headingLevel = (state: EditorState): number | null => (state.selection.$from.parent.type === heading ? (state.selection.$from.parent.attrs.level as number) : null);

function inQuote(state: EditorState): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).type === blockquote) return true;
  return false;
}

/** Accepts web, mail and site-relative addresses; adds https:// to a bare domain. */
export function cleanLink(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^(https?:\/\/|mailto:|\/|#)/i.test(value)) return value;
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(value)) return `https://${value}`;
  return null;
}

class BubbleView {
  readonly element: HTMLElement;
  private readonly buttons: HTMLElement;
  private readonly linkForm: HTMLFormElement;
  private readonly linkInput: HTMLInputElement;
  private readonly pressed: { button: HTMLButtonElement; active: (state: EditorState) => boolean }[] = [];
  private linkMode = false;

  constructor(private readonly view: EditorView) {
    const button = (label: string, content: Node | string, extraClass: string, run: () => void, active: (state: EditorState) => boolean) => {
      const element = h("button", { type: "button", class: ["ed-bubble-button", extraClass], "aria-label": label, title: label, "aria-pressed": "false", onmousedown: (event: MouseEvent) => event.preventDefault(), onclick: run }, content);
      this.pressed.push({ button: element, active });
      return element;
    };
    this.buttons = h(
      "div",
      { class: "ed-bubble-row" },
      button("Bold", "B", "ed-b-bold", () => this.run(toggleMark(strong)), (state) => markActive(state, strong)),
      button("Italic", "i", "ed-b-italic", () => this.run(toggleMark(em)), (state) => markActive(state, em)),
      button("Link", editorIcon("link"), "", () => this.toggleLink(), (state) => markActive(state, link)),
      h("span", { class: "ed-bubble-sep", "aria-hidden": "true" }),
      button("Big heading", "T", "ed-b-big", () => this.toggleHeading(BIG_HEADING), (state) => headingLevel(state) === BIG_HEADING),
      button("Small heading", "T", "ed-b-small", () => this.toggleHeading(SMALL_HEADING), (state) => headingLevel(state) === SMALL_HEADING),
      button("Quote", "“", "ed-b-quote", () => this.run(inQuote(this.view.state) ? lift : wrapIn(blockquote)), inQuote),
    );
    // A text field with the URL keyboard: native url validation refuses /about, #part and bare
    // domains, which cleanLink accepts and normalises in applyLink.
    this.linkInput = h("input", { type: "text", inputmode: "url", class: "ed-bubble-input", dataset: { unsent: "" }, placeholder: "Paste a link and press Enter", "aria-label": "Link address", autocomplete: "off" });
    this.linkForm = h("form", { class: "ed-bubble-link", hidden: true, onsubmit: (event: SubmitEvent) => (event.preventDefault(), this.applyLink()) }, this.linkInput);
    this.linkInput.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      this.closeLink(true);
    });
    this.linkInput.addEventListener("blur", () =>
      setTimeout(() => {
        // A dialog over the page, such as the one asking about unsaved work, takes the focus only for a while.
        const covered = this.linkInput.value.trim() !== "" && document.querySelector("dialog[open]") !== null;
        if (this.linkMode && !covered && !this.element.contains(document.activeElement)) this.closeLink(false);
      }),
    );
    this.element = h("div", { class: "ed-bubble", role: "toolbar", "aria-label": "Format selection", hidden: true }, this.buttons, this.linkForm);
    this.buttons.addEventListener("focusout", () => setTimeout(() => {
      if (!this.view.isDestroyed && !this.linkMode) this.update();
    }));
    view.dom.parentElement?.appendChild(this.element);
    this.update();
  }

  private run(command: (state: EditorState, dispatch?: EditorView["dispatch"]) => boolean): void {
    command(this.view.state, this.view.dispatch);
    this.view.focus();
  }

  private toggleHeading(level: number): void {
    this.run(headingLevel(this.view.state) === level ? setBlockType(paragraph) : setBlockType(heading, { level }));
  }

  /** Opens the address field, or removes the link when the selection already has one. */
  toggleLink(): void {
    const { state } = this.view;
    if (state.selection.empty) return;
    if (markActive(state, link)) return this.run(toggleMark(link));
    this.linkMode = true;
    this.buttons.hidden = true;
    this.linkForm.hidden = false;
    this.linkInput.value = "";
    this.linkInput.removeAttribute("aria-invalid");
    this.show();
    this.linkInput.focus();
  }

  private applyLink(): void {
    const href = cleanLink(this.linkInput.value);
    if (!href) return void this.linkInput.setAttribute("aria-invalid", "true");
    const { from, to } = this.view.state.selection;
    this.view.dispatch(this.view.state.tr.addMark(from, to, link.create({ href })));
    this.closeLink(true);
  }

  private closeLink(refocus: boolean): void {
    this.linkMode = false;
    this.buttons.hidden = false;
    this.linkForm.hidden = true;
    if (refocus) this.view.focus();
    this.update();
  }

  /** Drops an address being typed: another text took the place of the one it was for. */
  dropLink(): void {
    if (this.linkMode) this.closeLink(false);
  }

  /** Closes the bubble; returns true when it was open, so Escape stops here. */
  close(): boolean {
    if (this.element.hidden) return false;
    if (this.linkMode) this.closeLink(true);
    const { to } = this.view.state.selection;
    this.view.dispatch(this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, to)));
    return true;
  }

  private shouldShow(): boolean {
    const { selection } = this.view.state;
    if (this.linkMode) return true;
    if (selection.empty || !(selection instanceof TextSelection) || selection.$from.parent.type === codeBlock) return false;
    return this.view.hasFocus() || this.element.contains(document.activeElement);
  }

  private show(): void {
    this.element.hidden = false;
    const container = this.element.parentElement;
    if (!container) return;
    const { from, to } = this.view.state.selection;
    const start = this.view.coordsAtPos(from);
    const end = this.view.coordsAtPos(to);
    const box = container.getBoundingClientRect();
    const half = this.element.offsetWidth / 2;
    const middle = (start.left + (start.top === end.top ? end.right : start.left)) / 2;
    const left = Math.max(half + 8, Math.min(middle, document.documentElement.clientWidth - half - 8));
    const above = start.top - this.element.offsetHeight - BUBBLE_GAP;
    const below = above < 0 && end.bottom + BUBBLE_GAP + this.element.offsetHeight <= window.innerHeight;
    this.element.classList.toggle("ed-bubble-below", below);
    this.element.style.left = `${left - box.left}px`;
    this.element.style.top = `${(below ? end.bottom + BUBBLE_GAP : Math.max(0, above)) - box.top}px`;
  }

  update(): void {
    if (!this.shouldShow()) {
      this.element.hidden = true;
      return;
    }
    for (const item of this.pressed) item.button.setAttribute("aria-pressed", String(item.active(this.view.state)));
    this.show();
  }

  destroy(): void {
    this.element.remove();
  }
}

const bubbles = new WeakMap<EditorView, BubbleView>();

/** The live bubble for a view, for the Cmd+K shortcut and Escape. */
export const bubbleFor = (view: EditorView): BubbleView | undefined => bubbles.get(view);

/** The bubble as a ProseMirror plugin; it follows the selection and the editor's focus. */
export function bubblePlugin(): Plugin {
  return new Plugin({
    key: new PluginKey("kaku-bubble"),
    view: (view) => {
      const bubble = new BubbleView(view);
      bubbles.set(view, bubble);
      return bubble;
    },
    props: {
      handleDOMEvents: {
        focus: (view) => (bubbles.get(view)?.update(), false),
        blur: (view, event) => {
          // Clicks in the bubble keep it open; anywhere else hides it.
          const bubble = bubbles.get(view);
          if (!bubble?.element.contains(event.relatedTarget as Node | null)) setTimeout(() => bubble?.update());
          return false;
        },
      },
    },
  });
}
