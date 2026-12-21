// A streaming ZIP writer for Settings › Export. Files are stored without compression (most of an
// export is images that do not compress) and written as they are read, so the Worker never holds the
// whole archive in memory. Each file's CRC and size follow its data in a data descriptor, which
// every common unzip tool reads.
//
// Plain ZIP offsets are 32-bit, so one archive holds at most 4 GB; the caller checks the total first.

const LOCAL_HEADER = 0x04034b50;
const DATA_DESCRIPTOR = 0x08074b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL = 0x06054b50;
/** Bit 3: sizes and CRC come after the data. Bit 11: names are UTF-8. */
const FLAGS = 0x0808;
const VERSION = 20;
export const ZIP_MAX_BYTES = 0xffff_ffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function updateCrc(crc: number, bytes: Uint8Array): number {
  let value = crc ^ 0xffffffff;
  for (let index = 0; index < bytes.length; index++) value = CRC_TABLE[(value ^ bytes[index]!) & 0xff]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

/** MS-DOS date and time, which ZIP headers use. */
function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
    day: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

interface CentralRecord {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  time: number;
  day: number;
}

export class ZipWriter {
  private offset = 0;
  private readonly records: CentralRecord[] = [];
  private readonly encoder = new TextEncoder();

  constructor(private readonly writer: WritableStreamDefaultWriter<Uint8Array>) {}

  /** Adds one file from bytes or a stream. Names use forward slashes and never start with one. */
  async add(path: string, content: Uint8Array | ReadableStream<Uint8Array>, modified: Date = new Date()): Promise<void> {
    const name = this.encoder.encode(path.replace(/^\/+/, ""));
    const { time, day } = dosDateTime(modified);
    const offset = this.offset;
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, LOCAL_HEADER, true);
    header.setUint16(4, VERSION, true);
    header.setUint16(6, FLAGS, true);
    header.setUint16(8, 0, true);
    header.setUint16(10, time, true);
    header.setUint16(12, day, true);
    header.setUint16(26, name.length, true);
    await this.write(new Uint8Array(header.buffer));
    await this.write(name);

    let crc = 0;
    let size = 0;
    if (content instanceof Uint8Array) {
      crc = updateCrc(crc, content);
      size = content.length;
      await this.write(content);
    } else {
      const reader = content.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        crc = updateCrc(crc, value);
        size += value.length;
        await this.write(value);
      }
    }
    if (this.offset > ZIP_MAX_BYTES) throw new Error("The export passed 4 GB, the most one ZIP file holds.");

    const descriptor = new DataView(new ArrayBuffer(16));
    descriptor.setUint32(0, DATA_DESCRIPTOR, true);
    descriptor.setUint32(4, crc, true);
    descriptor.setUint32(8, size, true);
    descriptor.setUint32(12, size, true);
    await this.write(new Uint8Array(descriptor.buffer));
    this.records.push({ name, crc, size, offset, time, day });
  }

  /** Writes the central directory and closes the stream. */
  async finish(): Promise<void> {
    const start = this.offset;
    for (const record of this.records) {
      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, CENTRAL_HEADER, true);
      entry.setUint16(4, VERSION, true);
      entry.setUint16(6, VERSION, true);
      entry.setUint16(8, FLAGS, true);
      entry.setUint16(12, record.time, true);
      entry.setUint16(14, record.day, true);
      entry.setUint32(16, record.crc, true);
      entry.setUint32(20, record.size, true);
      entry.setUint32(24, record.size, true);
      entry.setUint16(28, record.name.length, true);
      entry.setUint32(42, record.offset, true);
      await this.write(new Uint8Array(entry.buffer));
      await this.write(record.name);
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, END_OF_CENTRAL, true);
    end.setUint16(8, this.records.length, true);
    end.setUint16(10, this.records.length, true);
    end.setUint32(12, this.offset - start, true);
    end.setUint32(16, start, true);
    await this.write(new Uint8Array(end.buffer));
    await this.writer.close();
  }

  private async write(bytes: Uint8Array): Promise<void> {
    this.offset += bytes.length;
    await this.writer.write(bytes);
  }
}
