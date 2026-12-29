// Takes the place a photo was taken out of its file, so that nobody can read it from the picture on the site. Only
// those values are overwritten, each at its own length: the picture, its colour profile, how it is turned and the
// camera's other details stay as they were. The untouched file is kept where visitors cannot reach it (store.ts).
//
// Values are looked for in the whole file rather than block by block, as phones append more pictures and short
// videos behind a JPEG, each with a place of its own, and AVIF keeps its details among the picture data.

import { crc32 } from "../lib/crc32";

const EXIF_GPS_TAG = 0x8825;
const LAST_GPS_TAG = 0x1f;
const MAX_DIRECTORY_ENTRIES = 200;
const ENTRY_BYTES = 12;
/** Bytes per value of each Exif type, by type number. */
const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8] as const;
const LONG = 4;

const SPACE = 0x20;
const PNG_START = 0x89;
const PNG_FIRST_CHUNK = 8;
/** An XMP value of a place is a short number or time. */
const MAX_XMP_VALUE = 200;
/** "+27.5916+086.5640+8850/", as phone videos write a place. */
const VIDEO_PLACE = /^[+-]\d{2}[\d.+-]*/;

const latin1 = new TextDecoder("latin1");
const textAt = (bytes: Uint8Array, start: number, length: number): string => latin1.decode(bytes.subarray(Math.max(start, 0), start + length));

/** Writes spaces over a stretch of text; false when it holds nothing but spaces. */
function writeSpaces(bytes: Uint8Array, start: number, end: number): boolean {
  if (bytes.subarray(start, end).every((byte) => byte === SPACE)) return false;
  bytes.fill(SPACE, start, end);
  return true;
}

/** Blanks the GPS directory of the Exif data that starts at `start`; false when no such directory is there. */
function blankExif(bytes: Uint8Array, start: number): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, bytes.byteLength - start);
  const little = bytes[start] === 0x49;
  const entriesOf = (directory: number): number[] | null => {
    if (directory < 8 || directory + 2 > view.byteLength) return null;
    const count = view.getUint16(directory, little);
    if (count < 1 || count > MAX_DIRECTORY_ENTRIES || directory + 2 + count * ENTRY_BYTES > view.byteLength) return null;
    return Array.from({ length: count }, (_, index) => directory + 2 + index * ENTRY_BYTES);
  };
  if (view.byteLength < 8) return false;
  const pointer = entriesOf(view.getUint32(4, little))?.find((entry) => view.getUint16(entry, little) === EXIF_GPS_TAG && view.getUint16(entry + 2, little) === LONG);
  if (pointer === undefined) return false;
  const directory = view.getUint32(pointer + 8, little);
  const entries = entriesOf(directory);
  // Picture data can look like the start of Exif by chance; it does not also hold a well-formed list of places.
  if (!entries?.every((entry) => view.getUint16(entry, little) <= LAST_GPS_TAG && TYPE_BYTES[view.getUint16(entry + 2, little)])) return false;
  for (const entry of entries) {
    const length = TYPE_BYTES[view.getUint16(entry + 2, little)]! * view.getUint32(entry + 4, little);
    if (length <= 4) continue;
    const at = start + view.getUint32(entry + 8, little);
    if (at + length <= bytes.length) bytes.fill(0, at, at + length);
  }
  // An empty directory: no entries, and none after it.
  bytes.fill(0, start + directory, start + directory + 2 + entries.length * ENTRY_BYTES);
  return true;
}

/** Blanks the value of an XMP property such as exif:GPSLatitude="27,35.5N", also when written as an element. */
function blankXmp(bytes: Uint8Array, at: number): boolean {
  if (textAt(bytes, at - 5, 8) !== "exif:GPS") return false;
  const [, before, open] = /^(GPS\w*\s*(?:=\s*(?=["'])|(?=>)))(["'>])/.exec(textAt(bytes, at, 100)) ?? [];
  if (!before || !open) return false;
  const start = at + before.length + 1;
  const end = bytes.indexOf((open === ">" ? "<" : open).charCodeAt(0), start);
  return end > start && end - start <= MAX_XMP_VALUE && writeSpaces(bytes, start, end);
}

/** Blanks the place in the short video that some phones append to a photo ("©xyz", a length and a language, the place). */
function blankVideoPlace(bytes: Uint8Array, at: number): boolean {
  if (textAt(bytes, at + 1, 3) !== "xyz") return false;
  const start = at + 8;
  const [place] = VIDEO_PLACE.exec(textAt(bytes, start, 60)) ?? [];
  return place !== undefined && writeSpaces(bytes, start, start + place.length);
}

/** Runs `blank` at every `byte` of the file and says whether it changed anything. */
function atEvery(bytes: Uint8Array, byte: number, blank: (at: number) => boolean): boolean {
  let changed = false;
  for (let at = bytes.indexOf(byte); at >= 0; at = bytes.indexOf(byte, at + 1)) changed = blank(at) || changed;
  return changed;
}

/** "II*\0" or "MM\0*", the first bytes of Exif data, found by their one asterisk. */
function exifAround(bytes: Uint8Array, asterisk: number): boolean {
  if (textAt(bytes, asterisk - 2, 4) === "II*\0") return blankExif(bytes, asterisk - 2);
  return textAt(bytes, asterisk - 3, 4) === "MM\0*" && blankExif(bytes, asterisk - 3);
}

/**
 * Compressed text in a PNG can hold Exif or XMP that cannot be searched, as ImageMagick writes it. The chunk is emptied
 * whole: its name stays, followed by spaces.
 */
function emptyPackedDetails(bytes: Uint8Array, type: string, start: number, length: number): boolean {
  if (type !== "zTXt" && type !== "tEXt" && type !== "iTXt") return false;
  const nameEnd = bytes.indexOf(0, start);
  if (nameEnd < 0 || nameEnd >= start + length) return false;
  const name = textAt(bytes, start, nameEnd - start);
  const isPacked = /^Raw profile type (exif|app1|xmp)$/i.test(name) || (type === "iTXt" && name === "XML:com.adobe.xmp" && bytes[nameEnd + 1] === 1);
  if (!isPacked) return false;
  bytes.set([0x74, 0x45, 0x58, 0x74], start - 4); // tEXt
  return writeSpaces(bytes, nameEnd + 1, start + length);
}

/** Empties the packed details of a PNG and writes the checksums of the chunks that `original` had otherwise. */
function finishPng(bytes: Uint8Array, original: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let changed = false;
  for (let at = PNG_FIRST_CHUNK; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at);
    const end = at + 8 + length;
    if (end + 4 > bytes.length) break;
    const type = textAt(bytes, at + 4, 4);
    changed = emptyPackedDetails(bytes, type, at + 8, length) || changed;
    const isPicture = type === "IDAT" || type === "fdAT";
    // Picture data is put back: anything found in it was there by chance.
    if (isPicture) bytes.set(original.subarray(at, end), at);
    else if (bytes.subarray(at, end).some((byte, index) => byte !== original[at + index])) view.setUint32(end, crc32(bytes.subarray(at + 4, end)));
    at = end + 4;
  }
  return changed;
}

/** A copy of the picture without the place it was taken, or null when the file does not say one. */
export function withoutLocation(original: Uint8Array): Uint8Array | null {
  const bytes = original.slice();
  const exif = atEvery(bytes, 0x2a, (at) => exifAround(bytes, at));
  const xmp = atEvery(bytes, 0x47, (at) => blankXmp(bytes, at));
  const video = atEvery(bytes, 0xa9, (at) => blankVideoPlace(bytes, at));
  const packed = bytes[0] === PNG_START && finishPng(bytes, original);
  return exif || xmp || video || packed ? bytes : null;
}
