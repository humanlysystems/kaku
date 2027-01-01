// The + beside an empty line (Editor, EditorAI and EditorPlusMenu mockups): image from Media, gallery,
// upload, video link, code block, divider, and the Support block while a support link is on in
// Integrations. Each replaces the empty line it was opened on.

import { Fragment, type Node as ProseNode, Slice } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey, TextSelection, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { videoLink } from "../../../src/lib/video-links";
import { bodySchema, MARKS, NODES } from "./editor-document";
import { GALLERY_MAX_IMAGES, galleryImage } from "./editor-gallery";
import { editorIcon, type EditorIconName } from "./editor-icons";
import type { MediaItem } from "./upload";
import { h } from "../dom";

export interface InsertSources {
  uploadImage?: (file: File) => Promise<MediaItem | null>;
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

/** Where a picture on its way belongs: the start of the line it was asked for on, or the gap that line left when it was deleted. */
interface Place {
  at: number;
  isGap: boolean;
}

/** The places by insertion. Each moves along with the edits made meanwhile. */
type Places = ReadonlyMap<object, Place>;
const placesKey = new PluginKey<Places>("kaku-insert");

/** Notes `place` for an insertion, or forgets it with null. */
export const notePlace = (state: EditorState, insertion: object, place: number | null): Transaction => state.tr.setMeta(placesKey, { insertion, place });
export const placeOf = (state: EditorState, insertion: object): Place | null => placesKey.getState(state)?.get(insertion) ?? null;

/** The place after an edit. A line is gone when the edit took what is inside it, and not when it became a heading, for one. */
function movedPlace(place: Place, edit: Transaction): Place {
  let { at, isGap } = place;
  for (const map of edit.mapping.maps) {
    isGap ||= map.mapResult(at + 1).deletedAcross;
    at = map.map(at);
  }
  return { at, isGap };
}

/**
 * Puts blocks that took a while where they were asked for: on the empty line there, after the block that holds
 * text by now, or where the line was when it is gone. The text someone has selected or is writing elsewhere stays as it is.
 */
export function insertAtPlace(state: EditorState, place: Place, blocks: ProseNode[]): Transaction {
  const at = state.doc.resolve(Math.min(place.at, state.doc.content.size));
  const block = at.depth || place.isGap ? null : at.nodeAfter;
  if (block?.type === nodes.paragraph && block.content.size === 0) {
    const wasHere = state.selection.empty && state.selection.from === at.pos + 1;
    const tr = state.tr.replaceWith(at.pos, at.pos + block.nodeSize, blocks);
    const end = at.pos + blocks.reduce((size, one) => size + one.nodeSize, 0);
    return wasHere ? tr.setSelection(TextSelection.near(tr.doc.resolve(end - 1))) : tr;
  }
  return state.tr.insert(at.depth ? at.after(1) : at.pos + (block?.nodeSize ?? 0), blocks);
}

/** The empty top-level paragraph the cursor sits in, as its start position, or null. */
function emptyLineAt({ selection }: EditorState): number | null {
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
  /** Counts the times the menu was opened. */
  private openings = 0;
  private linePos: number | null = null;

  constructor(
    private readonly view: EditorView,
    private readonly sources: InsertSources,
  ) {
    // Pressing a button keeps the cursor in the text, so the empty line stays the target. Safari does
    // not focus buttons on click, so without this the editor's blur would hide the menu mid-click.
    const keepFocus = (event: MouseEvent) => event.preventDefault();
    this.toggle = h("button", { type: "button", class: "ed-ins-toggle", "aria-label": "Insert", "aria-expanded": "false", onmousedown: keepFocus, onclick: () => this.setOpen(!this.open) }, editorIcon("plus", 16, 2));
    const action = (label: string, caption: string, iconName: EditorIconName, run: () => void) =>
      h("button", { type: "button", "aria-label": label, title: label, onmousedown: keepFocus, onclick: run },
        h("span", { class: "ed-ins-icon", "aria-hidden": "true" }, editorIcon(iconName, 18)), caption);
    this.supportButton = action("Support block", "Support", "support", () => this.replaceLine([nodes.support.create(), nodes.paragraph.create()]));
    this.actions = h(
      "div",
      { class: "ed-ins-actions", hidden: true },
      action("Image from Media", "Image", "image", () => void this.insertMedia(this.sources.fromMedia)),
      action("Gallery", "Gallery", "gallery", () => void this.insertGallery()),
      action("Upload a file", "Upload", "upload", () => void this.insertMedia(this.sources.upload)),
      action("Embed a video link", "Video", "video", () => this.showEmbedField()),
      action("Code block", "Code", "code", () => this.replaceLine([nodes.code_block.create()], true)),
      action("Table", "Table", "table", () => {
        const row = (type: typeof nodes.table_cell) => nodes.table_row.create(null, [type.createAndFill()!, type.createAndFill()!]);
        this.replaceLine([nodes.table.create(null, [row(nodes.table_header), row(nodes.table_cell)]), nodes.paragraph.create()]);
      }),
      action("Divider", "Divider", "divider", () => this.replaceLine([nodes.horizontal_rule.create(), nodes.paragraph.create()])),
      this.supportButton,
    );
    this.embedInput = h("input", { type: "url", class: ["inp", "ed-ins-input"], dataset: { unsent: "" }, placeholder: "Paste a YouTube or Vimeo link", "aria-label": "Video link", autocomplete: "off" });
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
    this.element.addEventListener("focusout", () => setTimeout(() => {
      if (!this.view.isDestroyed && !document.querySelector("dialog[open]")) this.update();
    }));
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
    if (open) {
      this.openings += 1;
      this.refreshSupport();
    }
    this.toggle.setAttribute("aria-expanded", String(open));
    this.toggle.setAttribute("aria-label", open ? "Close insert menu" : "Insert");
    this.toggle.classList.toggle("ed-ins-open", open);
    this.actions.hidden = !open;
    this.embedForm.hidden = true;
    this.embedInput.value = "";
    this.embedError.hidden = true;
    this.embedInput.removeAttribute("aria-invalid");
  }

  /** Dismiss without taking focus from the next field or reopening the keyboard. */
  drop(): void {
    if (this.open || !this.embedForm.hidden) this.setOpen(false);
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
    this.embedInput.removeAttribute("aria-invalid");
    this.embedError.hidden = true;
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
    await this.insertLater(async () => {
      const images = (await this.sources.pickImages(GALLERY_MAX_IMAGES)).filter((item) => item.mime.startsWith("image/")).map(galleryImage);
      return images.length ? nodes.gallery.create({ layout: "grid", images }) : null;
    });
  }

  private async insertMedia(source: () => Promise<MediaItem | null>): Promise<void> {
    await this.insertLater(async () => {
      const item = await source();
      if (!item) return null;
      return item.mime.startsWith("image/") ? nodes.image.create({ src: item.url, alt: item.alt || "" }) : nodes.paragraph.create(null, bodySchema.text(item.filename, [MARKS.link.create({ href: item.url })]));
    });
  }

  /** Inserts what a picker or an upload gives, on the line it was asked for. */
  private async insertLater(source: () => Promise<ProseNode | null>): Promise<void> {
    const insertion = {};
    const opening = this.openings;
    const { selection } = this.view.state;
    this.view.dispatch(notePlace(this.view.state, insertion, this.linePos ?? (selection.$from.depth ? selection.$from.before(1) : selection.from)));
    const content = await source();
    if (this.view.isDestroyed) return;
    // A menu opened again since, or a video link being typed in it, is someone's next insertion. After a cancel it stays for another choice.
    const place = placeOf(this.view.state, insertion);
    if ((content || place === null) && this.openings === opening && this.embedForm.hidden) this.setOpen(false);
    // Another copy of the text was loaded meanwhile, such as an earlier revision: the file belongs to the text it replaced.
    if (place === null) return;
    if (!content) return this.view.dispatch(notePlace(this.view.state, insertion, null));
    const before = this.view.state.selection;
    const active = document.activeElement;
    const waitedHere = this.view.hasFocus() || !active || active === document.body || (this.element.contains(active) && !this.embedForm.contains(active));
    const tr = insertAtPlace(this.view.state, place, [content, nodes.paragraph.create()]).setMeta(placesKey, { insertion, place: null });
    this.view.dispatch(tr);
    // Only for someone who waited on that line: nobody is taken away from what they write elsewhere, in the text or in another field.
    if (!waitedHere || !tr.selectionSet || before.eq(this.view.state.selection)) return;
    this.view.dispatch(this.view.state.tr.scrollIntoView());
    this.view.focus();
  }

  /**
   * Swaps the empty line for new blocks and puts the cursor in the last one, or inside the first when
   * `cursorInside` is set (a new code block).
   */
  private replaceLine(blocks: ProseNode[], cursorInside = false): void {
    const { state } = this.view;
    const remembered = this.linePos !== null && this.linePos < state.doc.content.size ? state.doc.nodeAt(this.linePos) : null;
    const line = remembered && remembered.type === nodes.paragraph && remembered.content.size === 0 ? this.linePos! : emptyLineAt(this.view.state);
    // An empty paragraph is two positions wide: its opening and closing token.
    // Between paragraphs the next line is already writable. Avoid a second blank line below the divider.
    const continueBelow = line !== null && blocks[0]?.type === nodes.horizontal_rule && state.doc.nodeAt(line + 2)?.type === nodes.paragraph;
    if (continueBelow) blocks = blocks.slice(0, 1);
    const tr = line === null ? state.tr.replaceSelection(new Slice(Fragment.from(blocks), 0, 0)) : state.tr.replaceWith(line, line + 2, blocks);
    const start = line ?? tr.selection.from;
    const end = start + blocks.reduce((size, block) => size + block.nodeSize, 0);
    const cursor = cursorInside ? start + 1 : continueBelow ? end + 1 : end - 1;
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(cursor, tr.doc.content.size))));
    this.view.dispatch(tr.scrollIntoView());
    this.setOpen(false);
    this.view.focus();
  }

  update(): void {
    const focusHere = this.element.contains(document.activeElement);
    const line = this.view.hasFocus() || focusHere ? emptyLineAt(this.view.state) : null;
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

function insertImages(view: EditorView, files: FileList | undefined, sources: InsertSources, position?: number): boolean {
  const upload = sources.uploadImage;
  const images = Array.from(files ?? []).filter((file) => file.type.startsWith("image/"));
  if (!upload || !images.length) return false;
  const insertion = {};
  const start = view.state.doc.resolve(position ?? view.state.selection.from);
  view.dispatch(notePlace(view.state, insertion, start.depth ? start.before(1) : start.pos));
  void (async () => {
    const blocks: ProseNode[] = [];
    for (const file of images) {
      if (view.isDestroyed || !placeOf(view.state, insertion)) return;
      const item = await upload(file);
      if (item) blocks.push(nodes.image.create({ src: item.url, alt: item.alt || "" }));
    }
    if (view.isDestroyed) return;
    const place = placeOf(view.state, insertion);
    if (!place) return;
    if (!blocks.length) return view.dispatch(notePlace(view.state, insertion, null));
    view.dispatch(insertAtPlace(view.state, place, [...blocks, nodes.paragraph.create()]).setMeta(placesKey, { insertion, place: null }));
  })();
  return true;
}

export function insertPlugin(sources: InsertSources): Plugin {
  return new Plugin({
    key: placesKey,
    state: {
      init: (): Places => new Map(),
      apply(transaction, places: Places): Places {
        const noted = transaction.getMeta(placesKey) as { insertion: object; place: number | null } | undefined;
        if (!noted && !(places.size && transaction.docChanged)) return places;
        const next = new Map([...places].map(([insertion, place]) => [insertion, movedPlace(place, transaction)]));
        if (noted?.place === null) next.delete(noted.insertion);
        else if (noted) next.set(noted.insertion, { at: noted.place, isGap: false });
        return next;
      },
    },
    view: (view) => {
      const insert = new InsertView(view, sources);
      inserts.set(view, insert);
      return insert;
    },
    props: {
      // Reserve space only on the active empty line, without modifying the saved document.
      decorations(state) {
        const line = emptyLineAt(state);
        return line === null ? null : DecorationSet.create(state.doc, [Decoration.node(line, line + 2, { class: "ed-insert-line" })]);
      },
      handlePaste: (view, event) => insertImages(view, event.clipboardData?.files, sources),
      handleDrop: (view, event) => insertImages(view, event.dataTransfer?.files, sources, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos),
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
