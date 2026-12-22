import { describe, expect, it } from "vitest";
import { encodeCentralHeader, encodeDataDescriptor, encodeEnd, encodeLocalHeader, ZipWriter } from "../src/export/zip";

const GB = 1024 * 1024 * 1024;

/** Runs a ZipWriter into memory and returns every byte it wrote. */
async function writeArchive(startOffset: number, fill: (zip: ZipWriter) => Promise<void>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const stream = new WritableStream<Uint8Array>({ write: (chunk) => void chunks.push(chunk.slice()) });
  const zip = new ZipWriter(stream.getWriter(), startOffset);
  await fill(zip);
  await zip.finish();
  const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

interface ParsedEnd {
  count: number;
  directoryStart: number;
  directorySize: number;
  zip64: boolean;
}

/**
 * Reads the end records the way an unzip tool does: the plain end record last, then, when it carries
 * the markers, the locator just before it and the ZIP64 end record the locator points at. `base` is
 * the archive offset of `bytes[0]`.
 */
function readEnd(bytes: Uint8Array, base: number): ParsedEnd {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const plain = { count: view.getUint16(end + 10, true), directorySize: view.getUint32(end + 12, true), directoryStart: view.getUint32(end + 16, true) };
  if (plain.count !== 0xffff && plain.directorySize !== 0xffffffff && plain.directoryStart !== 0xffffffff) {
    expect(view.getUint32(end - 20, true)).not.toBe(0x07064b50);
    return { ...plain, zip64: false };
  }
  const locator = end - 20;
  expect(view.getUint32(locator, true)).toBe(0x07064b50);
  expect(view.getUint32(locator + 16, true)).toBe(1);
  const record = Number(view.getBigUint64(locator + 8, true)) - base;
  expect(record).toBe(locator - 56);
  expect(view.getUint32(record, true)).toBe(0x06064b50);
  expect(view.getBigUint64(record + 4, true)).toBe(44n);
  expect(view.getUint16(record + 14, true)).toBe(45);
  expect(view.getBigUint64(record + 24, true)).toBe(view.getBigUint64(record + 32, true));
  return { count: Number(view.getBigUint64(record + 32, true)), directorySize: Number(view.getBigUint64(record + 40, true)), directoryStart: Number(view.getBigUint64(record + 48, true)), zip64: true };
}

interface ParsedHeader {
  name: string;
  size: number;
  offset: number;
  version: number;
  length: number;
}

/** One central header, taking the size and offset from the ZIP64 extra field where the plain field holds the marker. */
function readCentralHeader(view: DataView, at: number): ParsedHeader {
  expect(view.getUint32(at, true)).toBe(0x02014b50);
  const nameLength = view.getUint16(at + 28, true);
  const extraLength = view.getUint16(at + 30, true);
  let size = view.getUint32(at + 24, true);
  let offset = view.getUint32(at + 42, true);
  let cursor = at + 46 + nameLength;
  if (extraLength > 0) {
    expect(view.getUint16(cursor, true)).toBe(0x0001);
    expect(view.getUint16(cursor + 2, true)).toBe(extraLength - 4);
    cursor += 4;
    if (size === 0xffffffff) {
      size = Number(view.getBigUint64(cursor, true));
      expect(Number(view.getBigUint64(cursor + 8, true))).toBe(size);
      expect(view.getUint32(at + 20, true)).toBe(0xffffffff);
      cursor += 16;
    }
    if (offset === 0xffffffff) offset = Number(view.getBigUint64(cursor, true));
  }
  const name = new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset + at + 46, nameLength));
  return { name, size, offset, version: view.getUint16(at + 6, true), length: 46 + nameLength + extraLength };
}

describe("ZIP64 export archives", () => {
  it("writes ZIP64 offsets and end records when the files start past 4 GB", async () => {
    const base = 5 * GB;
    const first = new TextEncoder().encode("first file");
    const second = new TextEncoder().encode("second file, a little longer");
    const bytes = await writeArchive(base, async (zip) => {
      await zip.add("a.txt", first);
      await zip.add("media/b.txt", second);
    });
    const view = new DataView(bytes.buffer);
    const end = readEnd(bytes, base);
    expect(end).toMatchObject({ zip64: true, count: 2 });
    expect(end.directoryStart).toBeGreaterThan(base);

    let cursor = end.directoryStart - base;
    const files = new Map<string, Uint8Array>();
    for (let index = 0; index < end.count; index++) {
      const header = readCentralHeader(view, cursor);
      expect(header.version).toBe(45);
      expect(header.offset).toBeGreaterThanOrEqual(base);
      const local = header.offset - base;
      expect(view.getUint32(local, true)).toBe(0x04034b50);
      const start = local + 30 + view.getUint16(local + 26, true);
      files.set(header.name, bytes.subarray(start, start + header.size));
      // A file under 4 GB keeps the 16-byte data descriptor even past 4 GB of offset.
      expect(view.getUint32(start + header.size, true)).toBe(0x08074b50);
      cursor += header.length;
    }
    expect(cursor).toBe(end.directoryStart - base + end.directorySize);
    expect(files.get("a.txt")).toEqual(first);
    expect(files.get("media/b.txt")).toEqual(second);
  });

  it("keeps an archive inside the plain limits plain", async () => {
    const bytes = await writeArchive(0, (zip) => zip.add("only.txt", new TextEncoder().encode("hello")));
    const end = readEnd(bytes, 0);
    expect(end).toMatchObject({ zip64: false, count: 1, directoryStart: 30 + 8 + 5 + 16 });
    expect(readCentralHeader(new DataView(bytes.buffer), end.directoryStart).version).toBe(20);
  });

  it("writes the ZIP64 end record when there are more files than 16 bits count", async () => {
    const count = 0xffff + 10;
    const empty = new Uint8Array(0);
    const bytes = await writeArchive(0, async (zip) => {
      for (let index = 0; index < count; index++) await zip.add(`f/${index}`, empty);
    });
    const view = new DataView(bytes.buffer);
    expect(view.getUint16(bytes.length - 22 + 10, true)).toBe(0xffff);
    const end = readEnd(bytes, 0);
    expect(end).toMatchObject({ zip64: true, count });
    // The directory itself is under 4 GB, so its plain offset is still exact.
    expect(view.getUint32(bytes.length - 22 + 16, true)).toBe(end.directoryStart);
    let cursor = end.directoryStart;
    let last: ParsedHeader | null = null;
    for (let index = 0; index < count; index++) {
      last = readCentralHeader(view, cursor);
      cursor += last.length;
    }
    expect(last?.name).toBe(`f/${count - 1}`);
  }, 30_000); // writes and reads 65,545 entries; under a full parallel run that passes the 5 s default

  it("encodes a file larger than 4 GB with 8-byte sizes in its descriptor and central header", () => {
    const size = 5 * GB + 123;
    const descriptor = new DataView(encodeDataDescriptor(0xdeadbeef, size).buffer);
    expect(descriptor.byteLength).toBe(24);
    expect(descriptor.getUint32(0, true)).toBe(0x08074b50);
    expect(descriptor.getUint32(4, true)).toBe(0xdeadbeef);
    expect(Number(descriptor.getBigUint64(8, true))).toBe(size);
    expect(Number(descriptor.getBigUint64(16, true))).toBe(size);
    expect(encodeDataDescriptor(1, 100).byteLength).toBe(16);

    const offset = 6 * GB;
    const header = encodeCentralHeader({ name: new TextEncoder().encode("big.mov"), crc: 1, size, offset, time: 0, day: 0 });
    const view = new DataView(header.buffer);
    expect(view.getUint16(30, true)).toBe(4 + 24);
    expect(readCentralHeader(view, 0)).toMatchObject({ name: "big.mov", size, offset, version: 45, length: header.length });

    const sizeOnly = new DataView(encodeCentralHeader({ name: new Uint8Array([0x61]), crc: 1, size, offset: 10, time: 0, day: 0 }).buffer);
    expect(sizeOnly.getUint16(30, true)).toBe(4 + 16);
    expect(readCentralHeader(sizeOnly, 0)).toMatchObject({ size, offset: 10 });
  });

  it("puts a ZIP64 extra field in the local header of a file declared at 4 GB or more, matching its 8-byte descriptor", async () => {
    const local = new DataView(encodeLocalHeader(new TextEncoder().encode("big.mov"), 0, 0, true).buffer);
    expect(local.getUint16(4, true)).toBe(45);
    expect(local.getUint32(18, true)).toBe(0xffffffff);
    expect(local.getUint32(22, true)).toBe(0xffffffff);
    expect(local.getUint16(28, true)).toBe(20);
    expect(local.getUint16(30 + 7, true)).toBe(0x0001);
    expect(local.getUint16(30 + 9, true)).toBe(16);
    expect(encodeLocalHeader(new Uint8Array([0x61]), 0, 0, false).length).toBe(31);

    // A stream declared past 4 GB (the size D1 records) gets the field before any byte is written,
    // and its descriptor and central header use 8-byte sizes even though this one is short.
    const body = new Uint8Array([1, 2, 3]);
    const bytes = await writeArchive(0, (zip) => zip.add("big.mov", new Blob([body]).stream(), new Date(), 5 * GB));
    const view = new DataView(bytes.buffer);
    expect(view.getUint16(4, true)).toBe(45);
    expect(view.getUint16(28, true)).toBe(20);
    const dataStart = 30 + "big.mov".length + 20;
    expect(bytes.subarray(dataStart, dataStart + 3)).toEqual(body);
    const descriptor = dataStart + 3;
    expect(view.getUint32(descriptor, true)).toBe(0x08074b50);
    expect(Number(view.getBigUint64(descriptor + 8, true))).toBe(3);
    expect(Number(view.getBigUint64(descriptor + 16, true))).toBe(3);
    expect(readCentralHeader(view, descriptor + 24)).toMatchObject({ name: "big.mov", size: 3, version: 45 });

    // An ordinary file stays plain.
    const plain = await writeArchive(0, (zip) => zip.add("small.txt", new Blob([body]).stream(), new Date(), 3));
    expect(new DataView(plain.buffer).getUint16(28, true)).toBe(0);
  });

  it("encodes the end records with markers only for the fields that overflow", () => {
    const directoryStart = 4 * GB + 1;
    const end = encodeEnd(3, directoryStart, 300, directoryStart + 300);
    const view = new DataView(end.buffer);
    expect(end.length).toBe(56 + 20 + 22);
    expect(Number(view.getBigUint64(56 + 8, true))).toBe(directoryStart + 300);
    expect(view.getUint16(76 + 10, true)).toBe(3);
    expect(view.getUint32(76 + 12, true)).toBe(300);
    expect(view.getUint32(76 + 16, true)).toBe(0xffffffff);
    expect(encodeEnd(3, 1000, 300, 1300).length).toBe(22);
  });
});
