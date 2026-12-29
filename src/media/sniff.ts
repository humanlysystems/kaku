// Decides a file's type from its first bytes and reads image sizes from the file itself, never from
// what the browser claims (docs/design.md, "Media storage"). Animated GIF, WebP and PNG are walked
// frame by frame with hard stops, so a small file cannot expand into a huge decode.

import { MEDIA_LIMITS } from "../config";

export type MediaKind = "jpeg" | "png" | "webp" | "gif" | "avif" | "pdf";

export interface SniffResult {
  kind: MediaKind;
  mime: string;
  extension: string;
  width: number | null;
  height: number | null;
  frames: number;
}

export class MediaError extends Error {}

const MIME: Record<MediaKind, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif", pdf: "application/pdf" };
const EXTENSION: Record<MediaKind, string> = { jpeg: "jpg", png: "png", webp: "webp", gif: "gif", avif: "avif", pdf: "pdf" };

const JPEG_EXIF_MARKER = 0xe1;
/** The Exif tag that says how to turn the picture, and the size of one tag. */
const EXIF_ORIENTATION = 0x0112;
const EXIF_ENTRY_BYTES = 12;

const ascii = (bytes: Uint8Array, start: number, length: number): string => String.fromCharCode(...bytes.subarray(start, start + length));
const u16be = (bytes: Uint8Array, at: number): number => ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
const u16le = (bytes: Uint8Array, at: number): number => (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
const u24le = (bytes: Uint8Array, at: number): number => u16le(bytes, at) | ((bytes[at + 2] ?? 0) << 16);
const u32be = (bytes: Uint8Array, at: number): number => ((bytes[at] ?? 0) * 0x1000000) + (((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0));
const u32le = (bytes: Uint8Array, at: number): number => u16le(bytes, at) + u16le(bytes, at + 2) * 0x10000;

function detect(bytes: Uint8Array): MediaKind | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (ascii(bytes, 0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "webp";
  if (ascii(bytes, 0, 6) === "GIF87a" || ascii(bytes, 0, 6) === "GIF89a") return "gif";
  if (ascii(bytes, 4, 4) === "ftyp" && ["avif", "avis"].includes(ascii(bytes, 8, 4))) return "avif";
  if (ascii(bytes, 0, 5) === "%PDF-") return "pdf";
  return null;
}

/**
 * Whether the Exif data between `start` and `blockEnd` says the picture is shown on its side (orientations 5 to 8), as
 * an upright phone photo does. Browsers turn it, so its width and height are the other way round from the stored ones.
 */
function isTurned(bytes: Uint8Array, start: number, blockEnd: number): boolean {
  const littleEndian = ascii(bytes, start, 2) === "II";
  const u16 = littleEndian ? u16le : u16be;
  const directory = start + (littleEndian ? u32le : u32be)(bytes, start + 4);
  // The block's own length bounds the walk, whatever entry count the file claims.
  const end = Math.min(blockEnd, directory + 2 + u16(bytes, directory) * EXIF_ENTRY_BYTES);
  for (let entry = directory + 2; entry + EXIF_ENTRY_BYTES <= end; entry += EXIF_ENTRY_BYTES) {
    if (u16(bytes, entry) === EXIF_ORIENTATION) return u16(bytes, entry + 8) >= 5 && u16(bytes, entry + 8) <= 8;
  }
  return false;
}

/** The size a JPEG is shown at. */
function jpegSize(bytes: Uint8Array): [number, number] {
  let at = 2;
  let turned = false;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) throw new MediaError("The JPEG file is damaged.");
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const length = u16be(bytes, at + 2);
    // Start-of-frame markers carry the size; C4, C8 and CC are other tables.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const [width, height] = [u16be(bytes, at + 7), u16be(bytes, at + 5)];
      return turned ? [height, width] : [width, height];
    }
    if (length < 2) throw new MediaError("The JPEG file is damaged.");
    if (marker === JPEG_EXIF_MARKER) turned ||= ascii(bytes, at + 4, 6) === "Exif\0\0" && isTurned(bytes, at + 10, at + 2 + length);
    at += 2 + length;
  }
  throw new MediaError("The JPEG file has no size.");
}

function pngInfo(bytes: Uint8Array): { size: [number, number]; frames: number } {
  if (ascii(bytes, 12, 4) !== "IHDR") throw new MediaError("The PNG file is damaged.");
  let frames = 1;
  let turned = false;
  // An acTL chunk before the image data marks an animated PNG and says how many frames it has.
  let at = 8;
  for (let chunk = 0; chunk < 1000 && at + 8 <= bytes.length; chunk++) {
    const length = u32be(bytes, at);
    const type = ascii(bytes, at + 4, 4);
    if (type === "acTL") frames = u32be(bytes, at + 8);
    if (type === "eXIf") turned = isTurned(bytes, at + 8, at + 8 + length);
    if (type === "IDAT" || type === "IEND") break;
    at += 12 + length;
  }
  const [width, height] = [u32be(bytes, 16), u32be(bytes, 20)];
  return { size: turned ? [height, width] : [width, height], frames };
}

function gifInfo(bytes: Uint8Array): { size: [number, number]; frames: number } {
  const size: [number, number] = [u16le(bytes, 6), u16le(bytes, 8)];
  let at = 13;
  const flags = bytes[10] ?? 0;
  if (flags & 0x80) at += 3 * (1 << ((flags & 0x07) + 1));
  let frames = 0;
  const skipSubBlocks = (start: number): number => {
    let position = start;
    while (position < bytes.length) {
      const length = bytes[position] ?? 0;
      position += 1;
      if (length === 0) return position;
      position += length;
    }
    throw new MediaError("The GIF file is damaged.");
  };
  while (at < bytes.length) {
    const block = bytes[at];
    if (block === 0x3b) return { size, frames };
    if (block === 0x21) {
      at = skipSubBlocks(at + 2);
    } else if (block === 0x2c) {
      frames += 1;
      if (frames > MEDIA_LIMITS.maxFrames) throw new MediaError(`Animated images may have at most ${MEDIA_LIMITS.maxFrames} frames.`);
      const width = u16le(bytes, at + 5);
      const height = u16le(bytes, at + 7);
      if (width > size[0] || height > size[1]) throw new MediaError("The GIF file is damaged.");
      const imageFlags = bytes[at + 9] ?? 0;
      at += 10;
      if (imageFlags & 0x80) at += 3 * (1 << ((imageFlags & 0x07) + 1));
      at = skipSubBlocks(at + 1);
    } else {
      throw new MediaError("The GIF file is damaged.");
    }
  }
  return { size, frames: Math.max(frames, 1) };
}

function webpInfo(bytes: Uint8Array): { size: [number, number]; frames: number } {
  const first = ascii(bytes, 12, 4);
  if (first === "VP8 ") return { size: [u16le(bytes, 26) & 0x3fff, u16le(bytes, 28) & 0x3fff], frames: 1 };
  if (first === "VP8L") {
    const bits = u32le(bytes, 21);
    return { size: [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1], frames: 1 };
  }
  if (first !== "VP8X") throw new MediaError("The WebP file is damaged.");
  const size: [number, number] = [u24le(bytes, 24) + 1, u24le(bytes, 27) + 1];
  let frames = 0;
  let at = 12;
  while (at + 8 <= bytes.length) {
    if (ascii(bytes, at, 4) === "ANMF") {
      frames += 1;
      if (frames > MEDIA_LIMITS.maxFrames) throw new MediaError(`Animated images may have at most ${MEDIA_LIMITS.maxFrames} frames.`);
    }
    const length = u32le(bytes, at + 4);
    at += 8 + length + (length % 2);
  }
  return { size, frames: Math.max(frames, 1) };
}

/** Finds the first `ispe` (image spatial extents) property, which holds an AVIF image's size. */
function avifSize(bytes: Uint8Array): [number, number] {
  const limit = Math.min(bytes.length - 16, 64 * 1024);
  for (let at = 0; at < limit; at++) {
    if (bytes[at] === 0x69 && ascii(bytes, at, 4) === "ispe") return [u32be(bytes, at + 8), u32be(bytes, at + 12)];
  }
  throw new MediaError("The AVIF file has no size.");
}

/** Identifies the file and checks it against the size, frame and pixel limits. */
export function sniffMedia(bytes: Uint8Array): SniffResult {
  const kind = detect(bytes);
  if (!kind) throw new MediaError("Upload a JPEG, PNG, WebP, GIF, AVIF or PDF file. SVG is not accepted.");
  const base = { kind, mime: MIME[kind], extension: EXTENSION[kind] };
  if (kind === "pdf") return { ...base, width: null, height: null, frames: 0 };
  const info =
    kind === "jpeg" ? { size: jpegSize(bytes), frames: 1 } : kind === "png" ? pngInfo(bytes) : kind === "gif" ? gifInfo(bytes) : kind === "webp" ? webpInfo(bytes) : { size: avifSize(bytes), frames: 1 };
  const [width, height] = info.size;
  if (width < 1 || height < 1) throw new MediaError("The image has no size.");
  if (width > MEDIA_LIMITS.maxDimension || height > MEDIA_LIMITS.maxDimension) throw new MediaError(`Images may be at most ${MEDIA_LIMITS.maxDimension} by ${MEDIA_LIMITS.maxDimension} pixels.`);
  if (info.frames > MEDIA_LIMITS.maxFrames) throw new MediaError(`Animated images may have at most ${MEDIA_LIMITS.maxFrames} frames.`);
  if (width * height * info.frames > MEDIA_LIMITS.maxTotalPixels) throw new MediaError("The animation is too large.");
  return { ...base, width, height, frames: info.frames };
}
