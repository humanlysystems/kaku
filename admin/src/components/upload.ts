// Uploads a file to Media. For images the browser also makes 2000, 1200 and 600 px wide WebP copies
// (docs/design.md, "Media storage"), so no paid image service is needed; the server checks each copy
// and serves the original when a copy is missing.

import { api } from "../api";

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

export async function uploadFile(file: File, place: UploadPlace): Promise<MediaItem> {
  const params = new URLSearchParams({ filename: file.name, place: place.place, ...(place.place === "entry" ? { entry: place.entry } : {}) });
  const { media } = await api.upload<{ media: MediaItem }>(`/media?${params}`, file);
  const variants = await uploadCopies(file, media);
  return { ...media, variants: variants.length ? variants : media.variants };
}

/** Opens the file picker and resolves with the chosen files. */
export function pickFiles(multiple = true, accept = ACCEPTED_TYPES): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.addEventListener("change", () => resolve(Array.from(input.files ?? [])));
    input.click();
  });
}

/** The srcset for an image with sized copies, for previews in the admin. */
export const srcset = (media: Pick<MediaItem, "url" | "variants">): string =>
  media.variants.map((width) => `${media.url.replace(/\.[a-z0-9]+$/, "")}-${width}.webp ${width}w`).join(", ");
