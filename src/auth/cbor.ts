// A minimal CBOR decoder (RFC 8949) for WebAuthn attestation objects and COSE keys. It handles the
// types those use: integers, byte and text strings, arrays, maps, tags, simple values and floats.
// Indefinite lengths are refused: WebAuthn requires canonical CBOR, which never uses them.

export type CborValue = number | bigint | Uint8Array | string | boolean | null | undefined | CborValue[] | Map<CborValue, CborValue>;

export class CborError extends Error {}

const MAX_DEPTH = 16;
const MAX_ITEMS = 4096;

export function decodeCbor(bytes: Uint8Array): CborValue {
  const { value, offset } = decodeCborPrefix(bytes, 0);
  if (offset !== bytes.byteLength) throw new CborError("Trailing bytes after CBOR value");
  return value;
}

/** Decodes one value starting at `start` and returns it with the offset just past it. */
export function decodeCborPrefix(bytes: Uint8Array, start: number): { value: CborValue; offset: number } {
  const reader = new Reader(bytes, start);
  const value = reader.read(0);
  return { value, offset: reader.offset };
}

class Reader {
  private readonly view: DataView;

  constructor(
    private readonly bytes: Uint8Array,
    public offset: number,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  read(depth: number): CborValue {
    if (depth > MAX_DEPTH) throw new CborError("CBOR nested too deeply");
    const initial = this.byte();
    const major = initial >> 5;
    const info = initial & 0x1f;
    if (major === 7) return this.simple(info);
    const argument = this.argument(info);
    switch (major) {
      case 0:
        return argument;
      case 1:
        return typeof argument === "bigint" ? -1n - argument : -1 - argument;
      case 2:
        return this.take(this.length(argument));
      case 3:
        return new TextDecoder("utf-8", { fatal: true }).decode(this.take(this.length(argument)));
      case 4: {
        const count = this.count(argument);
        const items: CborValue[] = [];
        for (let index = 0; index < count; index++) items.push(this.read(depth + 1));
        return items;
      }
      case 5: {
        const count = this.count(argument);
        const map = new Map<CborValue, CborValue>();
        for (let index = 0; index < count; index++) {
          const key = this.read(depth + 1);
          if (map.has(key)) throw new CborError("Duplicate CBOR map key");
          map.set(key, this.read(depth + 1));
        }
        return map;
      }
      default:
        // Major type 6 is a tag: WebAuthn never needs the tag number, only the value it wraps.
        return this.read(depth + 1);
    }
  }

  private byte(): number {
    if (this.offset >= this.bytes.byteLength) throw new CborError("CBOR ended early");
    return this.bytes[this.offset++] as number;
  }

  private take(length: number): Uint8Array {
    if (this.offset + length > this.bytes.byteLength) throw new CborError("CBOR ended early");
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  private argument(info: number): number | bigint {
    if (info < 24) return info;
    if (info === 24) return this.byte();
    if (info === 25) return this.view.getUint16(this.advance(2));
    if (info === 26) return this.view.getUint32(this.advance(4));
    if (info === 27) {
      const value = this.view.getBigUint64(this.advance(8));
      return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
    }
    throw new CborError("Indefinite or reserved CBOR length");
  }

  private advance(length: number): number {
    if (this.offset + length > this.bytes.byteLength) throw new CborError("CBOR ended early");
    const at = this.offset;
    this.offset += length;
    return at;
  }

  private length(argument: number | bigint): number {
    if (typeof argument === "bigint" || argument > this.bytes.byteLength - this.offset) throw new CborError("CBOR length past the end");
    return argument;
  }

  private count(argument: number | bigint): number {
    if (typeof argument === "bigint" || argument > MAX_ITEMS) throw new CborError("CBOR collection too large");
    return argument;
  }

  private simple(info: number): CborValue {
    if (info === 20) return false;
    if (info === 21) return true;
    if (info === 22) return null;
    if (info === 23) return undefined;
    if (info === 25) return halfToNumber(this.view.getUint16(this.advance(2)));
    if (info === 26) return this.view.getFloat32(this.advance(4));
    if (info === 27) return this.view.getFloat64(this.advance(8));
    throw new CborError("Unsupported CBOR simple value");
  }
}

function halfToNumber(half: number): number {
  const exponent = (half >> 10) & 0x1f;
  const fraction = half & 0x3ff;
  const sign = half & 0x8000 ? -1 : 1;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}
