// A gallery in the editor (EditorGallery mockup): its photos in the chosen layout, each with a drag
// handle, Remove and its own caption, and a toolbar above it and a line of help below it while it is
// selected: the layout, Add images and Remove gallery. Every change is one transaction on the gallery's attributes, so undo
// steps back through them as through typing.

import type { Node as ProseNode } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorView, NodeView } from "prosemirror-view";
import type { GalleryImage, GalleryLayout } from "../../../src/content/body";
import { h } from "../dom";
import { editorIcon, type EditorIconName } from "./editor-icons";
import type { MediaItem } from "./upload";
import { toast } from "./ui";

/** The server's limit (src/config.ts, GALLERY_LIMITS.images); the server refuses a longer gallery. */
export const GALLERY_MAX_IMAGES = 40;
/** The server's limit on one caption (GALLERY_LIMITS.captionChars); the server refuses a longer one. */
export const GALLERY_CAPTION_MAX = 300;

const GALLERY_HINT = "Drag a photo by its handle to move it; the line shows where it lands. Each photo also has Remove. Each photo has its own caption. Add images picks more from Media or uploads new ones.";

/** A caption as stored: one line, so pasted line breaks become spaces, and no longer than the server keeps. */
export const galleryCaption = (text: string): string => text.replace(/\s*\n\s*/g, " ").slice(0, GALLERY_CAPTION_MAX);

const LAYOUTS: { value: GalleryLayout; label: string; title: string; icon: EditorIconName }[] = [
  { value: "grid", label: "Layout: grid", title: "Grid", icon: "layoutGrid" },
  { value: "columns", label: "Layout: two columns", title: "Two columns", icon: "layoutColumns" },
  { value: "feature", label: "Layout: one tall and two small", title: "One tall and two small", icon: "layoutFeature" },
];
const LAYOUT_WORDS: Record<GalleryLayout, string> = { grid: "grid layout", columns: "two columns layout", feature: "one tall and two small layout" };

/** A photo for a gallery from a Media item: its address, its description from Media and no caption yet. */
export const galleryImage = (item: MediaItem): GalleryImage => ({ src: item.url, alt: item.alt || "", caption: "" });

/** Moves one item of a list to another index, returning a new list. */
export function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item!);
  return next;
}

export interface GallerySources {
  /** Picks images from Media or uploads new ones; resolves with them, or [] when cancelled. */
  pickImages: (limit: number) => Promise<MediaItem[]>;
}

/**
 * The picture that follows the pointer while a photo is dragged (EditorGallery mockup): the whole photo
 * with its handle, tilted and lifted. The browser copies the element when the drag starts, so it is
 * in the page only for that moment.
 */
function showDragPreview(transfer: DataTransfer, image: GalleryImage): void {
  const preview = h(
    "div",
    { class: "ed-gallery-drag-preview", "aria-hidden": "true" },
    h("div", { class: "ed-gallery-picture" }, h("img", { src: image.src, alt: "" }), h("span", { class: ["ed-gallery-control", "ed-gallery-grip"] }, editorIcon("grip", 14, 3.2))),
  );
  document.body.append(preview);
  transfer.setDragImage(preview, 24, 24);
  setTimeout(() => preview.remove(), 0);
}

/** The gallery's two attributes, as the body stores them and a project's fields keep them. */
export interface GalleryState {
  layout: GalleryLayout;
  images: GalleryImage[];
}

/** Where a gallery's changes go: the post editor's document, or a project's fields. */
export interface GalleryHost extends GallerySources {
  write(changes: Partial<GalleryState>): void;
  /** Removes the whole gallery. */
  remove(): void;
  /** Selects the gallery as one block; only the post editor has a selection to put it in. */
  select?(): void;
}

/**
 * The gallery's toolbar and photos, drawn from a GalleryState. Every change goes to the host, which
 * hands the new state back through update(), so the post editor's undo history sees each step.
 */
export class GalleryEditor {
  readonly dom: HTMLElement;
  private readonly toolbar: HTMLElement;
  private readonly grid: HTMLElement;
  private readonly status: HTMLElement;
  private readonly layoutButtons: HTMLButtonElement[];
  /** The photo being dragged, by index, while a drag is under way. */
  private dragFrom: number | null = null;

  constructor(
    private state: GalleryState,
    private readonly host: GalleryHost,
  ) {
    const toolButton = (label: string, title: string | null, iconName: EditorIconName, run: () => void, text?: string) =>
      h("button", { type: "button", class: ["ed-bubble-button", text && "ed-gallery-add"], "aria-label": text ? undefined : label, title: title ?? undefined, onclick: run }, editorIcon(iconName, 18), text ?? null);
    this.layoutButtons = LAYOUTS.map((layout) => toolButton(layout.label, layout.title, layout.icon, () => this.host.write({ layout: layout.value })));
    const separator = () => h("span", { class: "ed-bubble-sep", "aria-hidden": "true" });
    this.toolbar = h(
      "div",
      { class: ["ed-bubble", "ed-gallery-toolbar"], role: "toolbar", "aria-label": "Gallery" },
      this.layoutButtons,
      separator(),
      toolButton("Add images", null, "plus", () => void this.addImages(), "Add images"),
      separator(),
      toolButton("Remove gallery", "Remove gallery", "trash", () => this.host.remove()),
    );
    this.grid = h("div", { class: "ed-gallery-grid", role: "group" });
    // Moves by keyboard are read out here, since the photo itself does not move under the focus.
    this.status = h("span", { class: "vh", role: "status" });
    this.dom = h("div", { class: "ed-gallery", contenteditable: "false" }, this.toolbar, this.grid, h("p", { class: "ed-gallery-hint" }, GALLERY_HINT), this.status);
    this.dom.addEventListener("mousedown", (event) => {
      if (event.target === this.grid || event.target === this.dom) this.host.select?.();
    });
    this.draw();
  }

  /** True for the controls inside the gallery, which handle their own events. */
  ownsEvent(event: Event): boolean {
    return event.target !== this.dom && event.target !== this.grid;
  }

  private get images(): GalleryImage[] {
    return this.state.images;
  }

  private async addImages(): Promise<void> {
    const room = GALLERY_MAX_IMAGES - this.images.length;
    if (room <= 0) return toast(`A gallery holds up to ${GALLERY_MAX_IMAGES} photos.`, "error");
    const items = await this.host.pickImages(room);
    const added = items.filter((item) => item.mime.startsWith("image/")).map(galleryImage);
    if (added.length) this.host.write({ images: [...this.images, ...added].slice(0, GALLERY_MAX_IMAGES) });
  }

  /** Removing the last photo removes the gallery, as an empty gallery is not one the server keeps. */
  private removeImage(index: number): void {
    if (this.images.length === 1) return this.host.remove();
    this.host.write({ images: this.images.filter((_, at) => at !== index) });
  }

  private moveImage(from: number, to: number, byKeyboard: boolean): void {
    if (to < 0 || to >= this.images.length || to === from) return;
    this.host.write({ images: moved(this.images, from, to) });
    if (!byKeyboard) return;
    this.status.textContent = `Photo moved to position ${to + 1} of ${this.images.length}.`;
    this.grid.querySelectorAll<HTMLButtonElement>(".ed-gallery-grip")[to]?.focus();
  }

  private photo(image: GalleryImage, index: number): HTMLElement {
    const number = index + 1;
    const grip = h("button", { type: "button", class: ["ed-gallery-control", "ed-gallery-grip"], "aria-label": `Drag to move photo ${number}`, draggable: "true" }, editorIcon("grip", 14, 3.2));
    grip.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      this.moveImage(index, index + step, true);
    });
    const remove = h("button", { type: "button", class: ["ed-gallery-control", "ed-gallery-remove"], "aria-label": `Remove photo ${number} from the gallery`, onclick: () => this.removeImage(index) }, editorIcon("close", 14, 2));
    // maxlength stops typing and pasting at the server's limit, as the cover caption does.
    const caption = h("textarea", { class: ["ed-caption", "ed-gallery-caption"], rows: 1, maxlength: GALLERY_CAPTION_MAX, placeholder: "Add a caption", "aria-label": `Caption for photo ${number}`, value: image.caption });
    caption.addEventListener("input", () => this.writeCaption(index, caption.value));
    caption.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
    });
    const picture = h("div", { class: "ed-gallery-picture" }, h("img", { src: image.src, alt: image.alt, loading: "lazy" }), grip, remove);
    picture.addEventListener("click", (event) => {
      if (event.target === picture || event.target instanceof HTMLImageElement) this.host.select?.();
    });
    // While the photo is dragged its place shows an empty slot with this line instead of its caption.
    const movingLabel = h("span", { class: "ed-gallery-moving-label", "aria-hidden": "true" }, `Moving photo ${number}`);
    const figure = h("figure", { class: "ed-gallery-item" }, picture, caption, movingLabel);
    grip.addEventListener("dragstart", (event) => {
      this.dragFrom = index;
      event.dataTransfer?.setData("text/plain", String(index));
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        showDragPreview(event.dataTransfer, image);
      }
      figure.classList.add("ed-gallery-moving");
    });
    grip.addEventListener("dragend", () => {
      this.dragFrom = null;
      for (const item of this.grid.children) item.classList.remove("ed-gallery-moving", "ed-gallery-drop-before", "ed-gallery-drop-after");
    });
    figure.addEventListener("dragover", (event) => {
      if (this.dragFrom === null) return;
      event.preventDefault();
      // The line shows where the photo lands: before this one, or after it from the later half.
      const after = this.dropsAfter(event, figure);
      figure.classList.toggle("ed-gallery-drop-before", !after);
      figure.classList.toggle("ed-gallery-drop-after", after);
    });
    figure.addEventListener("dragleave", () => figure.classList.remove("ed-gallery-drop-before", "ed-gallery-drop-after"));
    figure.addEventListener("drop", (event) => {
      if (this.dragFrom === null) return;
      event.preventDefault();
      const target = index + (this.dropsAfter(event, figure) ? 1 : 0);
      this.moveImage(this.dragFrom, target > this.dragFrom ? target - 1 : target, false);
    });
    return figure;
  }

  private dropsAfter(event: DragEvent, figure: HTMLElement): boolean {
    const box = figure.getBoundingClientRect();
    return event.clientX > box.left + box.width / 2;
  }

  private writeCaption(index: number, text: string): void {
    const caption = galleryCaption(text);
    if (this.images[index]?.caption === caption) return;
    this.host.write({ images: this.images.map((image, at) => (at === index ? { ...image, caption } : image)) });
  }

  private draw(): void {
    const layout = this.state.layout;
    this.grid.className = `ed-gallery-grid ed-gallery-layout-${layout}`;
    this.grid.setAttribute("aria-label", `Gallery, ${this.images.length} ${this.images.length === 1 ? "photo" : "photos"}, ${LAYOUT_WORDS[layout]}.`);
    this.grid.replaceChildren(...this.images.map((image, index) => this.photo(image, index)));
    LAYOUTS.forEach((choice, index) => this.layoutButtons[index]?.setAttribute("aria-pressed", String(choice.value === layout)));
  }

  /**
   * Draws the gallery again unless only captions changed. Then each caption field takes its new text
   * in place, so the one being typed in keeps its focus and cursor.
   */
  update(next: GalleryState): void {
    const before = this.state;
    this.state = next;
    const onlyCaptions = next.layout === before.layout && next.images.length === before.images.length && next.images.every((image, index) => image.src === before.images[index]?.src && image.alt === before.images[index]?.alt);
    if (!onlyCaptions) return this.draw();
    this.grid.querySelectorAll("textarea").forEach((field, index) => {
      const caption = next.images[index]?.caption ?? "";
      if (galleryCaption(field.value) !== caption) field.value = caption;
    });
  }
}

/** A gallery block in the post editor: a GalleryEditor whose changes are transactions on the node. */
class GalleryView implements NodeView {
  readonly dom: HTMLElement;
  private readonly editor: GalleryEditor;

  constructor(
    private node: ProseNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    sources: GallerySources,
  ) {
    this.editor = new GalleryEditor(stateOf(node), { pickImages: sources.pickImages, write: (changes) => this.write(changes), remove: () => this.removeGallery(), select: () => this.select() });
    this.dom = this.editor.dom;
  }

  /** Replaces the gallery's attributes in one step. */
  private write(changes: Partial<GalleryState>): void {
    const position = this.getPos();
    if (position === undefined) return;
    this.view.dispatch(this.view.state.tr.setNodeMarkup(position, null, { ...this.node.attrs, ...changes }));
  }

  private select(): void {
    const position = this.getPos();
    if (position !== undefined) this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, position)));
  }

  private removeGallery(): void {
    const position = this.getPos();
    if (position === undefined) return;
    this.view.dispatch(this.view.state.tr.delete(position, position + this.node.nodeSize));
    this.view.focus();
  }

  update(node: ProseNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.editor.update(stateOf(node));
    return true;
  }

  selectNode(): void {
    this.dom.classList.add("ed-gallery-selected");
  }

  deselectNode(): void {
    this.dom.classList.remove("ed-gallery-selected");
  }

  // The controls handle their own events; ProseMirror sees the gallery as one block.
  stopEvent(event: Event): boolean {
    return this.editor.ownsEvent(event);
  }

  ignoreMutation(): boolean {
    return true;
  }
}

const stateOf = (node: ProseNode): GalleryState => ({ layout: node.attrs.layout as GalleryLayout, images: node.attrs.images as GalleryImage[] });

export const galleryView =
  (sources: GallerySources) =>
  (node: ProseNode, view: EditorView, getPos: () => number | undefined): NodeView =>
    new GalleryView(node, view, getPos, sources);
