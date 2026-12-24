// A WOFF2 file small enough for tests that still passes the server's structure check (checkWoff2).

/** The 48-byte header and a two-byte table directory: one known table (cmap, no transform) of `original` bytes. */
const WOFF2_PREAMBLE = 50;

/**
 * The smallest file the server takes as WOFF2: the signature, a header whose length field matches,
 * one table in the directory, a decoded size that holds it and compressed data up to the end.
 * `changes` overrides header fields, by byte offset, to make a damaged one.
 */
export function woff2(bytes = 64, changes: { numTables?: number; totalSfntSize?: number; totalCompressedSize?: number; flavor?: number; original?: number } = {}): Uint8Array {
  const file = new Uint8Array(bytes);
  const view = new DataView(file.buffer);
  const original = changes.original ?? 4;
  view.setUint32(0, 0x774f4632);
  view.setUint32(4, changes.flavor ?? 0x00010000);
  view.setUint32(8, bytes);
  view.setUint16(12, changes.numTables ?? 1);
  view.setUint32(16, changes.totalSfntSize ?? 12 + 16 + original);
  view.setUint32(20, changes.totalCompressedSize ?? bytes - WOFF2_PREAMBLE);
  file[48] = 0x00;
  file[49] = original;
  return file;
}
