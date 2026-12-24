// What the zip exports (Tumblr, Medium, Substack) share: reading a file of the zip as text, finding
// the pictures packed in it, and reading a relative address from one file of the zip.

import type { UnzippedFile } from "../../lib/unzip";
import { PACKED_PREFIX } from "../model";

export type PackedFiles = ReadonlyMap<string, UnzippedFile>;

const PICTURE = /\.(?:jpe?g|png|gif|webp|avif)$/i;

export const textFile = (files: PackedFiles, path: string): string | null => {
  const file = files.get(path);
  return file ? new TextDecoder().decode(file.bytes) : null;
};

/** The zip path `reference` names when read from the file at `from`; null when it leaves the zip. */
export function zipPath(from: string, reference: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference) || reference.startsWith("/")) return null;
  const parts = from.split("/").slice(0, -1);
  for (const part of reference.split(/[?#]/)[0]!.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(decodeURIComponentSafe(part));
  }
  return parts.join("/");
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Every picture in the zip, keyed zip:<path>, for item bodies whose base address is zip:<file>. */
export function packedPictures(files: PackedFiles): Map<string, Uint8Array> {
  const pictures = new Map<string, Uint8Array>();
  for (const [path, file] of files) if (PICTURE.test(path)) pictures.set(`${PACKED_PREFIX}${path}`, file.bytes);
  return pictures;
}
