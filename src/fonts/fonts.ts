// Fonts the owner uploads in Appearance › Style › Your fonts (AppearanceStyleFontUpload mockup). Each
// family is up to three WOFF2 files kept in R2 under fonts/<id>/, listed in the heading and body font
// menus by its family name, and copied into each site version that uses it. A removed family's files
// stay while a kept site version was built with it, so Make live brings that version back whole.

import { FONT_LIMITS } from "../config";
import type { SettingsGroups } from "../db/settings";
import { fontFamiliesOf } from "../render/style-variables";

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

type FontChoices = Pick<SettingsGroups["appearance"], "headingFont" | "bodyFont" | "styles">;

export { fontFamiliesOf };

/** The uploaded fonts a site's style names, the only ones a site version draws. */
export function fontsInUse(fonts: readonly UploadedFont[], appearance: FontChoices): UploadedFont[] {
  const families = new Set(fontFamiliesOf(appearance));
  return fonts.filter((font) => families.has(font.family));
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
const WOFF2_SIGNATURE = 0x774f4632;
const WOFF2_HEADER_BYTES = 48;
/** The flavor of a font collection ("ttcf"), which a site's font menu has no use for. */
const COLLECTION_FLAVOR = 0x74746366;
/** A table entry whose tag is not one of the 63 known ones carries its own four-byte tag. */
const ARBITRARY_TAG = 0x3f;
/** Known tags 10 (glyf) and 11 (loca) are transformed at version 0; every other table at a non-zero version. */
const GLYF_INDEX = 10;
const LOCA_INDEX = 11;
/** The table directory of an OpenType font: a 12-byte header and 16 bytes per table. */
const SFNT_HEADER_BYTES = 12;
const SFNT_ENTRY_BYTES = 16;
/** The largest decoded font accepted. A WOFF2 file at the upload limit decodes to a fraction of this. */
const MAX_SFNT_BYTES = 32 * 1024 * 1024;
/** The compressed data may be padded to a four-byte boundary when nothing follows it. */
const MAX_END_PADDING = 3;

/** The header fields the checks read, in the order the WOFF2 specification gives them. */
interface Woff2Header {
  flavor: number;
  length: number;
  numTables: number;
  reserved: number;
  totalSfntSize: number;
  totalCompressedSize: number;
  metaOffset: number;
  metaLength: number;
  privOffset: number;
  privLength: number;
}

function readHeader(view: DataView): Woff2Header {
  return {
    flavor: view.getUint32(4),
    length: view.getUint32(8),
    numTables: view.getUint16(12),
    reserved: view.getUint16(14),
    totalSfntSize: view.getUint32(16),
    totalCompressedSize: view.getUint32(20),
    metaOffset: view.getUint32(28),
    metaLength: view.getUint32(32),
    privOffset: view.getUint32(40),
    privLength: view.getUint32(44),
  };
}

/** Reads a UIntBase128 at `offset`: at most five bytes, no leading zero byte, and no overflow past 32 bits. */
function readBase128(view: DataView, offset: number): { value: number; next: number } | null {
  let value = 0;
  for (let index = 0; index < 5; index++) {
    if (offset + index >= view.byteLength) return null;
    const byte = view.getUint8(offset + index);
    if (index === 0 && byte === 0x80) return null;
    if (value > 0x1ffffff) return null;
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return { value, next: offset + index + 1 };
  }
  return null;
}

/** Walks the table directory; returns where it ends and the tables' total original length, or null when it does not parse inside the file. */
function readDirectory(view: DataView, numTables: number): { end: number; originalBytes: number } | null {
  let offset = WOFF2_HEADER_BYTES;
  let originalBytes = 0;
  for (let table = 0; table < numTables; table++) {
    if (offset >= view.byteLength) return null;
    const flags = view.getUint8(offset++);
    const tagIndex = flags & 0x3f;
    if (tagIndex === ARBITRARY_TAG) offset += 4;
    const original = readBase128(view, offset);
    if (!original) return null;
    offset = original.next;
    originalBytes += original.value;
    const version = flags >> 6;
    const transformed = tagIndex === GLYF_INDEX || tagIndex === LOCA_INDEX ? version === 0 : version !== 0;
    if (transformed) {
      const transformLength = readBase128(view, offset);
      if (!transformLength) return null;
      offset = transformLength.next;
    }
  }
  return offset <= view.byteLength ? { end: offset, originalBytes } : null;
}

/** True when an optional block (metadata or private data) is absent, or sits after the font data and inside the file. */
const blockFits = (offset: number, length: number, dataEnd: number, fileLength: number): boolean => length === 0 || (offset >= dataEnd && offset + length <= fileLength);

/**
 * Checks one uploaded file: the size limit, the WOFF2 signature and header, a table directory that
 * parses inside the file, a decoded size that can hold those tables, and compressed data that fits
 * between the directory and the end of the file. The header's own length field must match the file,
 * so a file cut short or padded is refused too. The data itself is not decompressed: the checks are
 * there to turn away files that are not fonts, and the browser draws or ignores the rest.
 */
export function checkWoff2(bytes: Uint8Array, label: string): void {
  if (bytes.byteLength > FONT_LIMITS.fileBytes) throw new FontError(`The ${label} file is larger than ${FONT_LIMITS.fileBytes / 1024 / 1024} MB.`, "files");
  const notWoff2 = new FontError(`The ${label} file is not a WOFF2 font.`, "files");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < WOFF2_HEADER_BYTES || view.getUint32(0) !== WOFF2_SIGNATURE) throw notWoff2;
  const header = readHeader(view);
  if (header.length !== bytes.byteLength) throw new FontError(`The ${label} file is damaged: its size does not match its header.`, "files");
  if (header.flavor === COLLECTION_FLAVOR) throw new FontError(`The ${label} file is a font collection. Upload each font of it as its own family.`, "files");
  if (header.reserved !== 0 || header.numTables === 0) throw notWoff2;
  const directory = readDirectory(view, header.numTables);
  if (!directory) throw notWoff2;
  const smallestSfnt = SFNT_HEADER_BYTES + SFNT_ENTRY_BYTES * header.numTables + directory.originalBytes;
  if (header.totalSfntSize < smallestSfnt || header.totalSfntSize > MAX_SFNT_BYTES) throw notWoff2;
  const dataEnd = directory.end + header.totalCompressedSize;
  const hasBlocks = header.metaLength > 0 || header.privLength > 0;
  const dataFits = header.totalCompressedSize > 0 && dataEnd <= bytes.byteLength && (hasBlocks || bytes.byteLength - dataEnd <= MAX_END_PADDING);
  if (!dataFits || !blockFits(header.metaOffset, header.metaLength, dataEnd, bytes.byteLength) || !blockFits(header.privOffset, header.privLength, dataEnd, bytes.byteLength)) throw notWoff2;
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
