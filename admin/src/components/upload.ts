// Uploads a file to Media. For images the browser also makes 2000, 1200 and 600 px wide WebP copies
// (docs/design.md, "Media storage"), so no paid image service is needed; the server checks each copy
// and serves the original when a copy is missing.

import { api } from "../api";
import { router } from "../router";

export const ACCEPTED_TYPES = "image/jpeg,image/png,image/webp,image/gif,image/avif,application/pdf";
const VARIANT_WIDTHS = [2000, 1200, 600];
const WEBP_QUALITY = 0.82;

export interface MediaItem {
  id: string;
  url: string;
  filename: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  alt: string;
  folder: string;
  variants: number[];
  uploaded_at: string;
  uploaded_by: string;
  uses?: number;
}

export type UploadPlace = { place: "library" } | { place: "home" } | { place: "projects" } | { place: "entry"; entry: string };

async function webpCopy(bitmap: ImageBitmap, width: number): Promise<Blob | null> {
  const height = Math.round((bitmap.height * width) / bitmap.width);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(bitmap, 0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: "image/webp", quality: WEBP_QUALITY });
  // Browsers without a WebP encoder hand back PNG; those copies are skipped.
  return blob.type === "image/webp" ? blob : null;
}

/** Makes and uploads the sized copies. A failure here leaves the original in place, so it is logged only. */
async function uploadCopies(file: File, media: MediaItem): Promise<number[]> {
  if (!media.width || media.mime === "image/gif" || media.mime === "application/pdf" || typeof OffscreenCanvas === "undefined") return [];
  const bitmap = await createImageBitmap(file);
  let widths: number[] = [];
  try {
    for (const width of VARIANT_WIDTHS.filter((candidate) => candidate < (media.width ?? 0))) {
      const copy = await webpCopy(bitmap, width);
      if (copy) widths = (await api.upload<{ variants: number[] }>(`/media/${media.id}/variants/${width}`, copy)).variants;
    }
  } catch (error) {
    console.warn("Sized copies were not made", error);
  } finally {
    bitmap.close();
  }
  return widths;
}

interface Upload {
  /** The screen (router.opened) it was started on. */
  openedOn: number;
  /** False once its file was removed or replaced: nothing waits for it, or asks about it, any more. */
  isWanted: () => boolean;
  sent: Promise<MediaItem>;
}
const underWay = new Set<Upload>();
const uploadsOf = (openedOn: number): Upload[] => [...underWay].filter((upload) => upload.openedOn === openedOn && upload.isWanted());

/** Whether a file is still on its way from the open screen, whose form would lose it when it is left now. */
export const isUploadingHere = (): boolean => uploadsOf(router.opened).length > 0;

/**
 * Waits for the files on their way into the open screen's form, so that a save or a publish has them. False when
 * one did not get there, which its own message says, or when the screen was left meanwhile.
 */
export async function uploadsReady(): Promise<boolean> {
  const openedOn = router.opened;
  const settled = new Map<Upload, Promise<void>>();
  const failed: Upload[] = [];
  for (let waiting = uploadsOf(openedOn); waiting.length; waiting = uploadsOf(openedOn)) {
    for (const upload of waiting) if (!settled.has(upload)) settled.set(upload, upload.sent.then(() => undefined, () => void failed.push(upload)));
    // Looked at again after each one: a cover that arrives can make an older one unwanted, which may never end.
    await Promise.race(waiting.map((upload) => settled.get(upload)));
    if (failed.some((upload) => upload.isWanted())) return false;
    // The form takes the file in, and a batch starts its next one, before this goes on.
    await new Promise((resolve) => setTimeout(resolve));
    if (router.opened !== openedOn || failed.some((upload) => upload.isWanted())) return false;
  }
  return true;
}

/** `openedOn` is the screen the file was picked on: a batch goes on after its screen was left, and is none of the next one's. */
export async function uploadFile(file: File, place: UploadPlace, { openedOn = router.opened, isWanted = () => true }: Partial<Pick<Upload, "openedOn" | "isWanted">> = {}): Promise<MediaItem> {
  const upload: Upload = { openedOn, isWanted, sent: sendFile(file, place) };
  underWay.add(upload);
  try {
    return await upload.sent;
  } finally {
    underWay.delete(upload);
  }
}

async function sendFile(file: File, place: UploadPlace): Promise<MediaItem> {
  const params = new URLSearchParams({ filename: file.name, place: place.place, ...(place.place === "entry" ? { entry: place.entry } : {}) });
  const { media } = await api.upload<{ media: MediaItem }>(`/media?${params}`, file);
  const variants = await uploadCopies(file, media);
  return { ...media, variants: variants.length ? variants : media.variants };
}

/** Opens the file picker and resolves with the chosen files, or with none when it is cancelled. */
export function pickFiles(multiple = true, accept = ACCEPTED_TYPES): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.addEventListener("change", () => resolve(Array.from(input.files ?? [])));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}

/** The srcset for an image with sized copies, for previews in the admin. */
export const srcset = (media: Pick<MediaItem, "url" | "variants">): string =>
  media.variants.map((width) => `${media.url.replace(/\.[a-z0-9]+$/, "")}-${width}.webp ${width}w`).join(", ");
