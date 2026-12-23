// Fonts the owner uploads in Appearance › Style › Your fonts (AppearanceStyleFontUpload mockup). Each
// family is up to three WOFF2 files kept in R2 under fonts/<id>/, listed in the heading and body font
// menus by its family name, and copied into each site version that uses it, so an earlier site version
// keeps its fonts after one is removed.

import { FONT_LIMITS } from "../config";

export const FONT_STYLES = ["regular", "italic", "bold"] as const;
export type FontStyle = (typeof FONT_STYLES)[number];

/** A family as the build input and the admin see it: no R2 keys, only what is needed to draw it. */
export interface UploadedFont {
  id: string;
  family: string;
  /** The files it has, regular always first. */
  styles: FontStyle[];
  /** Bytes of all its files together, for the "3 WOFF2 files, 146 KB" line. */
  bytes: number;
}

/** What @font-face needs for one style: the weight and slant it stands for. */
export const FACE_OF: Record<FontStyle, { weight: number; style: "normal" | "italic" }> = {
  regular: { weight: 400, style: "normal" },
  italic: { weight: 400, style: "italic" },
  bold: { weight: 700, style: "normal" },
};

/** Where Kaku serves an uploaded file, and the address a build copies it from. */
export const UPLOADED_FONT_PREFIX = "/_kaku/uploaded-fonts/";
export const fontSource = (id: string, style: FontStyle): string => `${UPLOADED_FONT_PREFIX}${id}/${style}.woff2`;
export const fontKey = (id: string, style: FontStyle): string => `fonts/${id}/${style}.woff2`;

/** The R2 key an uploaded-font address names, or null when it is not one. Ids are 32 hex characters. */
export function keyForFontSource(path: string): string | null {
  const match = /^\/_kaku\/uploaded-fonts\/([0-9a-f]{32})\/(regular|italic|bold)\.woff2$/.exec(path);
  return match ? fontKey(match[1]!, match[2] as FontStyle) : null;
}

/** A refused upload, naming the form field it is about. */
export class FontError extends Error {
  constructor(
    message: string,
    readonly field: "family" | "files",
  ) {
    super(message);
  }
}

/** Every WOFF2 file opens with these four bytes ("wOF2"), and its header is 48 bytes long. */
const WOFF2_SIGNATURE = [0x77, 0x4f, 0x46, 0x32];
const WOFF2_HEADER_BYTES = 48;

/**
 * Checks one uploaded file: the WOFF2 signature, a whole header, and the size limit. The header's own
 * length field must match the file, so a file cut short or padded is refused too.
 */
export function checkWoff2(bytes: Uint8Array, label: string): void {
  if (bytes.byteLength > FONT_LIMITS.fileBytes) throw new FontError(`The ${label} file is larger than ${FONT_LIMITS.fileBytes / 1024 / 1024} MB.`, "files");
  const signed = bytes.byteLength >= WOFF2_HEADER_BYTES && WOFF2_SIGNATURE.every((byte, index) => bytes[index] === byte);
  if (!signed) throw new FontError(`The ${label} file is not a WOFF2 font.`, "files");
  const declaredLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8);
  if (declaredLength !== bytes.byteLength) throw new FontError(`The ${label} file is damaged: its size does not match its header.`, "files");
}

/**
 * A family name as stored: trimmed, single spaces, letters, digits, spaces, hyphens and apostrophes.
 * It is written into the generated stylesheet as a quoted font-family name, so nothing else gets in.
 */
export function checkFamilyName(sent: unknown): string {
  const name = typeof sent === "string" ? sent.trim().replace(/\s+/g, " ") : "";
  if (!name) throw new FontError("Give the font a family name.", "family");
  if (name.length > FONT_LIMITS.familyNameChars) throw new FontError(`A family name is at most ${FONT_LIMITS.familyNameChars} characters.`, "family");
  if (!/^[\p{L}\p{N}][\p{L}\p{N} '’-]*$/u.test(name)) throw new FontError("Use letters, digits, spaces, hyphens and apostrophes in the family name.", "family");
  return name;
}
