// The Media grid (Media mockup): square previews that select a file, and a tile for each upload
// still on its way.

import { h } from "../dom";
import { srcset, type MediaItem } from "./upload";

/** The grid is four columns wide at most, so a preview never needs more than this. */
const TILE_SIZES = "(max-width: 900px) 50vw, 240px";

export interface MediaRow extends MediaItem {
  trashed_at: string | null;
  /** 1 when the file as uploaded is kept apart, as the public one had its place removed. */
  has_original: number;
}

export interface PendingUpload {
  key: number;
  name: string;
}

/** An image preview with its sized copies, or a plain card naming the type for PDFs. */
export function mediaPreview(item: MediaItem, className: string, sizes: string, alt: string): HTMLElement {
  if (!item.mime.startsWith("image/")) return h("span", { class: [className, "media-doc"], "aria-hidden": alt ? undefined : "true" }, item.mime === "application/pdf" ? "PDF" : "File");
  return h("img", { class: className, src: item.url, srcset: item.variants.length ? srcset(item) : undefined, sizes: item.variants.length ? sizes : undefined, alt, loading: "lazy", decoding: "async" });
}

export function mediaTile(item: MediaRow, selected: boolean, onSelect: (item: MediaRow) => void): HTMLElement {
  return h("button", { type: "button", class: "media-tile", "aria-pressed": selected ? "true" : "false", dataset: { id: item.id }, onclick: () => onSelect(item) }, mediaPreview(item, "media-thumb", TILE_SIZES, ""), h("span", { class: "media-tile-name ellipsis" }, item.filename));
}

export function uploadTile(upload: PendingUpload): HTMLElement {
  return h("div", { class: "media-tile media-uploading" }, h("span", { class: ["media-thumb", "media-doc"] }, h("progress", { class: "media-progress", "aria-label": `Uploading ${upload.name}` })), h("span", { class: "media-tile-name ellipsis" }, upload.name));
}
