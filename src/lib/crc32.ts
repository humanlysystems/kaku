// The checksum that ZIP and PNG files carry. The table stays because wrangler.jsonc does not turn on nodejs_compat, so
// node:zlib's crc32 is not available to the Worker.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

/** The checksum of `bytes`, or of everything so far when `crc` is the checksum of what came before them. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let value = crc ^ 0xffffffff;
  for (let index = 0; index < bytes.length; index++) value = CRC_TABLE[(value ^ bytes[index]!) & 0xff]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
