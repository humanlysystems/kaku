// The + beside an empty line (Editor, EditorAI and EditorPlusMenu mockups): image from Media, gallery,
// upload, video link, code block, divider, and the Support block while a support link is on in
// Integrations. Each replaces the empty line it was opened on.

import { Fragment, type Node as ProseNode, Slice } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { videoLink } from "../../../src/lib/video-links";
import { bodySchema, MARKS, NODES } from "./editor-document";
import { GALLERY_MAX_IMAGES, galleryImage } from "./editor-gallery";
import { editorIcon, type EditorIconName } from "./editor-icons";
import type { MediaItem } from "./upload";
import { h } from "../dom";

export interface InsertSources {
  /** Opens the Media picker; resolves with the chosen image or null. */
  fromMedia: () => Promise<MediaItem | null>;
  /** Picks a file and uploads it into this entry's folder; resolves with it or null. */
  upload: () => Promise<MediaItem | null>;
  /** Picks several images from Media or uploads new ones, at most `limit`; resolves with them, or []. */
  pickImages: (limit: number) => Promise<MediaItem[]>;
  /** The support provider's name while a support link is on, such as "Ko-fi"; null hides the Support block. */
  supportLabel?: () => string | null;
}

const nodes = NODES;

/** The empty top-level paragraph the cursor sits in, as its start position, or null. */
function emptyLineAt(view: EditorView): number | null {
  const { selection } = view.state;
  const { $from } = selection;
  if (!selection.empty || $from.depth !== 1 || $from.parent.type !== nodes.paragraph || $from.parent.content.size > 0) return null;
  return $from.before();
}

class InsertView {
  readonly element: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private readonly actions: HTMLElement;
  private readonly embedForm: HTMLFormElement;
  private readonly embedInput: HTMLInputElement;
  private readonly embedError: HTMLElement;
  private readonly supportButton: HTMLButtonElement;
  private open = false;
  private linePos: number | null = null;

  constructor(
    private readonly view: EditorView,
    private readonly sources: InsertSources,
  ) {
    // Pressing a button keeps the cursor in the text, so the empty line stays the target. Safari does
    // not focus buttons on click, so without this the editor's blur would hide the menu mid-click.
    const keepFocus = (event: MouseEvent) => event.preventDefault();
    this.toggle = h("button", { type: "button", class: "ed-ins-toggle", "aria-label": "Insert", "aria-expanded": "false", onmousedown: keepFocus, onclick: () => this.setOpen(!this.open) }, editorIcon("plus", 16, 2));
    const action = (label: string, iconName: EditorIconName | null, run: () => void) =>
      h("button", { type: "button", "aria-label": label, title: label, onmousedown: keepFocus, onclick: run }, iconName ? editorIcon(iconName) : h("span", { class: "ed-ins-dots", "aria-hidden": "true" }, "···"));
    this.supportButton = action("Support block", "support", () => this.replaceLine([nodes.support.create(), nodes.paragraph.create()]));
    this.actions = h(
      "div",
      { class: "ed-ins-actions", hidden: true },
      action("Image from Media", "image", () => void this.insertMedia(this.sources.fromMedia)),
      action("Gallery", "gallery", () => void this.insertGallery()),
      action("Upload a file", "upload", () => void this.insertMedia(this.sources.upload)),
      action("Embed a video link", "video", () => this.showEmbedField()),
      action("Code block", "code", () => this.replaceLine([nodes.code_block.create()], true)),
      action("Divider", null, () => this.replaceLine([nodes.horizontal_rule.create(), nodes.paragraph.create()])),
      this.supportButton,
    );
    this.embedInput = h("input", { type: "url", class: ["inp", "ed-ins-input"], placeholder: "Paste a YouTube or Vimeo link", "aria-label": "Video link", autocomplete: "off" });
    this.embedError = h("span", { class: "field-error", role: "alert", hidden: true }, "Use a YouTube or Vimeo video address.");
    this.embedForm = h("form", { class: "ed-ins-embed", hidden: true, onsubmit: (event: SubmitEvent) => (event.preventDefault(), this.insertEmbed()) }, this.embedInput, this.embedError);
    this.embedInput.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      this.setOpen(false);
      this.view.focus();
    });
    this.element = h("div", { class: "ed-ins", role: "toolbar", "aria-label": "Insert", hidden: true }, h("div", { class: "ed-ins-row" }, this.toggle, this.actions), this.embedForm);
    view.dom.parentElement?.appendChild(this.element);
    this.update();
  }

  /** Shows the Support block only while a support link is on, named after its provider. */
  private refreshSupport(): void {
    const label = this.sources.supportLabel?.() ?? null;
    this.supportButton.hidden = !label;
    const name = label ? `Support block, ${label}` : "Support block";
    this.supportButton.setAttribute("aria-label", name);
    this.supportButton.title = name;
  }

  private setOpen(open: boolean): void {
    this.open = open;
    if (open) this.refreshSupport();
    this.toggle.setAttribute("aria-expanded", String(open));
    this.toggle.setAttribute("aria-label", open ? "Close insert menu" : "Insert");
    this.toggle.classList.toggle("ed-ins-open", open);
    this.actions.hidden = !open;
    this.embedForm.hidden = true;
    this.embedError.hidden = true;
  }

  /** Closes the menu; true when it was open, so Escape stops here. */
  close(): boolean {
    if (!this.open) return false;
    this.setOpen(false);
    this.view.focus();
    return true;
  }

  private showEmbedField(): void {
    this.embedForm.hidden = false;
    this.embedInput.value = "";
    this.embedInput.focus();
  }

  private insertEmbed(): void {
    const url = this.embedInput.value.trim();
    if (!videoLink(url)) {
      this.embedError.hidden = false;
      this.embedInput.setAttribute("aria-invalid", "true");
      return;
    }
    this.embedInput.removeAttribute("aria-invalid");
    this.replaceLine([nodes.embed.create({ url }), nodes.paragraph.create()]);
  }

  private async insertGallery(): Promise<void> {
    const images = (await this.sources.pickImages(GALLERY_MAX_IMAGES)).filter((item) => item.mime.startsWith("image/")).map(galleryImage);
    if (images.length) this.replaceLine([nodes.gallery.create({ layout: "grid", images }), nodes.paragraph.create()]);
  }

  private async insertMedia(source: () => Promise<MediaItem | null>): Promise<void> {
    const item = await source();
    if (!item) return;
    const content = item.mime.startsWith("image/")
      ? nodes.image.create({ src: item.url, alt: item.alt || "" })
      : nodes.paragraph.create(null, bodySchema.text(item.filename, [MARKS.link.create({ href: item.url })]));
    this.replaceLine([content, nodes.paragraph.create()]);
  }

  /**
   * Swaps the empty line for new blocks and puts the cursor in the last one, or inside the first when
   * `cursorInside` is set (a new code block). The line is found again here, because a picker or
   * upload may have run while the document changed.
   */
  private replaceLine(blocks: ProseNode[], cursorInside = false): void {
    const { state } = this.view;
    const remembered = this.linePos !== null && this.linePos < state.doc.content.size ? state.doc.nodeAt(this.linePos) : null;
    const line = remembered && remembered.type === nodes.paragraph && remembered.content.size === 0 ? this.linePos! : emptyLineAt(this.view);
    // An empty paragraph is two positions wide: its opening and closing token.
    const tr = line === null ? state.tr.replaceSelection(new Slice(Fragment.from(blocks), 0, 0)) : state.tr.replaceWith(line, line + 2, blocks);
    const start = line ?? tr.selection.from;
    const end = start + blocks.reduce((size, block) => size + block.nodeSize, 0);
    const cursor = cursorInside ? start + 1 : end - 1;
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(cursor, tr.doc.content.size))));
    this.view.dispatch(tr.scrollIntoView());
    this.setOpen(false);
    this.view.focus();
  }

  update(): void {
    const focusHere = this.element.contains(document.activeElement);
    const line = this.view.hasFocus() || focusHere ? emptyLineAt(this.view) : null;
    if (line === null && !(this.open && focusHere)) {
      this.element.hidden = true;
      if (this.open) this.setOpen(false);
      return;
    }
    if (line !== null) this.linePos = line;
    this.element.hidden = false;
    const container = this.element.parentElement;
    if (!container || this.linePos === null) return;
    const coords = this.view.coordsAtPos(this.linePos + 1);
    const lineHeight = coords.bottom - coords.top;
    this.element.style.top = `${coords.top - container.getBoundingClientRect().top + lineHeight / 2}px`;
  }

  destroy(): void {
    this.element.remove();
  }
}

const inserts = new WeakMap<EditorView, InsertView>();

/** The live insert menu for a view, for Escape. */
export const insertFor = (view: EditorView): InsertView | undefined => inserts.get(view);

export function insertPlugin(sources: InsertSources): Plugin {
  return new Plugin({
    key: new PluginKey("kaku-insert"),
    view: (view) => {
      const insert = new InsertView(view, sources);
      inserts.set(view, insert);
      return insert;
    },
    props: {
      handleDOMEvents: {
        focus: (view) => (inserts.get(view)?.update(), false),
        blur: (view, event) => {
          const insert = inserts.get(view);
          if (!insert?.element.contains(event.relatedTarget as Node | null)) setTimeout(() => insert?.update());
          return false;
        },
      },
    },
  });
}
