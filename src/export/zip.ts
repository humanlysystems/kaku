// A streaming ZIP writer for Settings › Export. Files are stored without compression (most of an
// export is images that do not compress) and written as they are read, so the Worker never holds the
// whole archive in memory. Each file's CRC and size follow its data in a data descriptor, which
// every common unzip tool reads.
//
// Plain ZIP counts files in 16 bits and sizes and offsets in 32. Past either limit the writer uses
// ZIP64 (APPNOTE 4.3.9, 4.4.3, 4.5.3): a file larger than 4 GB gets 8-byte sizes in its data
// descriptor and a ZIP64 extra field in its central header, and also in its local header when its
// size is known before its bytes are written, a file starting past 4 GB gets its
// offset in that extra field, and the archive ends with a ZIP64 end record and its locator before the
// plain end record. An archive inside the plain limits is written exactly as plain ZIP, so it opens
// everywhere.

import { crc32 } from "../lib/crc32";

import { MEMORY } from "../config";

const LOCAL_HEADER = 0x04034b50;
const DATA_DESCRIPTOR = 0x08074b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL = 0x06054b50;
const ZIP64_END_OF_CENTRAL = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EXTRA_TAG = 0x0001;
/** Bit 3: sizes and CRC come after the data. Bit 11: names are UTF-8. */
const FLAGS = 0x0808;
const VERSION = 20;
/** The version a reader needs for ZIP64 fields. */
const VERSION_ZIP64 = 45;
/** A 32-bit field holding this says the real value is in the ZIP64 extra field or end record. */
export const ZIP32_LIMIT = 0xffff_ffff;
/** A 16-bit file count holding this says the real count is in the ZIP64 end record. */
export const ZIP16_LIMIT = 0xffff;

/** MS-DOS date and time, which ZIP headers use. */
function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
    day: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

export interface CentralRecord {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  time: number;
  day: number;
  /** The local header carried a ZIP64 extra field, so every record of the file uses 8-byte sizes. */
  zip64?: boolean;
}

/** A field reaches the plain limit at the marker value itself, since that value means "see ZIP64". */
const overflows32 = (value: number): boolean => value >= ZIP32_LIMIT;

/**
 * The data descriptor: 16 bytes, or 24 with 8-byte sizes once the file passes 4 GB or its local
 * header carried a ZIP64 extra field. A streaming reader picks the descriptor's width from the local
 * header, so the two must agree even when the file turned out smaller than declared.
 */
export function encodeDataDescriptor(crc: number, size: number, zip64 = false): Uint8Array {
  const wide = zip64 || overflows32(size);
  const view = new DataView(new ArrayBuffer(wide ? 24 : 16));
  view.setUint32(0, DATA_DESCRIPTOR, true);
  view.setUint32(4, crc, true);
  if (wide) {
    view.setBigUint64(8, BigInt(size), true);
    view.setBigUint64(16, BigInt(size), true);
  } else {
    view.setUint32(8, size, true);
    view.setUint32(12, size, true);
  }
  return new Uint8Array(view.buffer);
}

/**
 * One central directory header with its name and, when the size or offset passes 4 GB, a ZIP64
 * extra field. The extra field holds only the values whose plain fields carry the marker, in the
 * order APPNOTE gives: uncompressed size, compressed size, offset.
 */
export function encodeCentralHeader(record: CentralRecord): Uint8Array {
  const wideSize = record.zip64 === true || overflows32(record.size);
  const wideOffset = overflows32(record.offset);
  const extraValues = [...(wideSize ? [record.size, record.size] : []), ...(wideOffset ? [record.offset] : [])];
  const extraLength = extraValues.length > 0 ? 4 + 8 * extraValues.length : 0;
  const bytes = new Uint8Array(46 + record.name.length + extraLength);
  const view = new DataView(bytes.buffer);
  const version = extraLength > 0 ? VERSION_ZIP64 : VERSION;
  view.setUint32(0, CENTRAL_HEADER, true);
  view.setUint16(4, version, true);
  view.setUint16(6, version, true);
  view.setUint16(8, FLAGS, true);
  view.setUint16(12, record.time, true);
  view.setUint16(14, record.day, true);
  view.setUint32(16, record.crc, true);
  view.setUint32(20, wideSize ? ZIP32_LIMIT : record.size, true);
  view.setUint32(24, wideSize ? ZIP32_LIMIT : record.size, true);
  view.setUint16(28, record.name.length, true);
  view.setUint16(30, extraLength, true);
  view.setUint32(42, wideOffset ? ZIP32_LIMIT : record.offset, true);
  bytes.set(record.name, 46);
  if (extraLength > 0) {
    const extra = 46 + record.name.length;
    view.setUint16(extra, ZIP64_EXTRA_TAG, true);
    view.setUint16(extra + 2, extraLength - 4, true);
    extraValues.forEach((value, index) => view.setBigUint64(extra + 4 + 8 * index, BigInt(value), true));
  }
  return bytes;
}

/**
 * The end of the archive: the ZIP64 end record and locator when the count, the directory's size or
 * its offset passes the plain limits, then the plain end record, whose fields then carry the markers.
 * `endOffset` is where these records start, which is where the ZIP64 end record sits.
 */
export function encodeEnd(count: number, directoryStart: number, directorySize: number, endOffset: number): Uint8Array {
  const zip64 = count >= ZIP16_LIMIT || overflows32(directoryStart) || overflows32(directorySize);
  const bytes = new Uint8Array((zip64 ? 56 + 20 : 0) + 22);
  const view = new DataView(bytes.buffer);
  let at = 0;
  if (zip64) {
    view.setUint32(0, ZIP64_END_OF_CENTRAL, true);
    // The record's size counts the bytes after this field: 56 - 12.
    view.setBigUint64(4, 44n, true);
    view.setUint16(12, VERSION_ZIP64, true);
    view.setUint16(14, VERSION_ZIP64, true);
    view.setBigUint64(24, BigInt(count), true);
    view.setBigUint64(32, BigInt(count), true);
    view.setBigUint64(40, BigInt(directorySize), true);
    view.setBigUint64(48, BigInt(directoryStart), true);
    view.setUint32(56, ZIP64_LOCATOR, true);
    view.setBigUint64(56 + 8, BigInt(endOffset), true);
    view.setUint32(56 + 16, 1, true);
    at = 76;
  }
  view.setUint32(at, END_OF_CENTRAL, true);
  view.setUint16(at + 8, Math.min(count, ZIP16_LIMIT), true);
  view.setUint16(at + 10, Math.min(count, ZIP16_LIMIT), true);
  view.setUint32(at + 12, Math.min(directorySize, ZIP32_LIMIT), true);
  view.setUint32(at + 16, Math.min(directoryStart, ZIP32_LIMIT), true);
  return bytes;
}

/**
 * A local file header. With `zip64` (a file declared at 4 GB or more), both 32-bit sizes carry the
 * marker and a ZIP64 extra field follows the name with both sizes. Bit 3 is set, so the sizes there
 * are zero (APPNOTE 4.4.4) and the real ones follow the data in the 8-byte data descriptor; the
 * field's presence is what tells a streaming reader to expect that wider descriptor.
 */
export function encodeLocalHeader(name: Uint8Array, time: number, day: number, zip64: boolean): Uint8Array {
  const extraLength = zip64 ? 4 + 16 : 0;
  const bytes = new Uint8Array(30 + name.length + extraLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, LOCAL_HEADER, true);
  view.setUint16(4, zip64 ? VERSION_ZIP64 : VERSION, true);
  view.setUint16(6, FLAGS, true);
  view.setUint16(8, 0, true);
  view.setUint16(10, time, true);
  view.setUint16(12, day, true);
  if (zip64) {
    view.setUint32(18, ZIP32_LIMIT, true);
    view.setUint32(22, ZIP32_LIMIT, true);
  }
  view.setUint16(26, name.length, true);
  view.setUint16(28, extraLength, true);
  bytes.set(name, 30);
  if (zip64) {
    const extra = 30 + name.length;
    view.setUint16(extra, ZIP64_EXTRA_TAG, true);
    view.setUint16(extra + 2, 16, true);
    // Both sizes stay zero: bit 3 puts the real ones in the data descriptor.
  }
  return bytes;
}

export interface DirectoryStore {
  put(part: number, bytes: Uint8Array): Promise<void>;
  get(part: number): Promise<Uint8Array>;
}

export class ZipWriter {
  private offset: number;
  private count = 0;
  private parts = 0;
  private directory: Uint8Array[] = [];
  private directoryBytes = 0;
  private readonly encoder = new TextEncoder();

  /**
   * `startOffset` is where the first byte lands in the archive. It is 0 for a whole archive; tests set
   * it past 4 GB to see the ZIP64 records without writing gigabytes.
   */
  constructor(
    private readonly writer: WritableStreamDefaultWriter<Uint8Array>,
    private readonly startOffset = 0,
    private readonly store?: DirectoryStore,
  ) {
    this.offset = startOffset;
  }

  /** Files written so far, for the log when an export stops early. */
  get filesWritten(): number {
    return this.count;
  }

  /** Bytes written so far, counted from `startOffset`. */
  get bytesWritten(): number {
    return this.offset - this.startOffset;
  }

  /**
   * Adds one file from bytes or a stream. Names use forward slashes and never start with one.
   * `declaredSize` is the size known before writing (media rows record it); at 4 GB or more the
   * local header gets a ZIP64 extra field to match the 8-byte data descriptor.
   */
  async add(path: string, content: Uint8Array | ReadableStream<Uint8Array>, modified: Date = new Date(), declaredSize = 0): Promise<void> {
    const name = this.encoder.encode(path.replace(/^\/+/, ""));
    const { time, day } = dosDateTime(modified);
    const offset = this.offset;
    const zip64 = overflows32(content instanceof Uint8Array ? content.length : declaredSize);
    await this.write(encodeLocalHeader(name, time, day, zip64));

    let crc = 0;
    let size = 0;
    if (content instanceof Uint8Array) {
      crc = crc32(content, crc);
      size = content.length;
      await this.write(content);
    } else {
      const reader = content.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          crc = crc32(value, crc);
          size += value.length;
          await this.write(value);
        }
      } catch (error) {
        await reader.cancel(error).catch(() => undefined);
        throw error;
      } finally { reader.releaseLock(); }
    }
    await this.write(encodeDataDescriptor(crc, size, zip64));
    const header = encodeCentralHeader({ name, crc, size, offset, time, day, zip64 });
    this.count++;
    this.directory.push(header);
    this.directoryBytes += header.length;
    if (this.store && this.directoryBytes >= MEMORY.directoryBlock) {
      const block = new Uint8Array(this.directoryBytes);
      let pos = 0;
      for (const bytes of this.directory) {
        block.set(bytes,pos);
        pos += bytes.length;
      }
      await this.store.put(this.parts++, block);
      this.directory = [];
      this.directoryBytes = 0;
    }
  }

  /** Writes the central directory and closes the stream. */
  async finish(): Promise<void> {
    const start = this.offset;
    if (this.store) for (let i=0;i<this.parts;i++) await this.write(await this.store.get(i));
    for (const bytes of this.directory) await this.write(bytes);
    await this.write(encodeEnd(this.count, start, this.offset - start, this.offset));
    await this.writer.close();
  }

  private async write(bytes: Uint8Array): Promise<void> {
    this.offset += bytes.length;
    await this.writer.write(bytes);
  }
}
