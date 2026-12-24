// A small ZIP reader for archives an owner uploads: a theme (docs/design.md, "Uploading a theme") and
// the zip exports Integrations › Import reads. Every archive is treated as hostile. The limits are
// checked while it is read, not after: the entry count and the declared sizes before anything is
// inflated, and each file's real size while it inflates, so a file that claims to be small and is not
// stops at its cap instead of filling the Worker's memory.
//
// Refused, and never unpacked: absolute paths, paths with `..`, `.` or empty parts, backslashes,
// hidden files and folders, symbolic links and other non-regular files, duplicate names (compared
// without regard to case, as Windows and macOS do), encrypted entries, ZIP64 and methods other than
// stored and deflate. The archive is read from its central directory, which is where unzip tools
// read it from too.

export interface UnzipLimits {
  /** Bytes of the archive itself. */
  archiveBytes: number;
  /** Files in the archive; folders do not count. */
  files: number;
  /** Bytes of every file once unpacked, together. */
  unpackedBytes: number;
  /** How many times its packed size one file may unpack to. */
  ratio: number;
  /** Lowercase extensions without the dot; null allows every type. */
  allowedExtensions: ReadonlySet<string> | null;
}

export type ZipProblemKind = "size" | "count" | "unpacked" | "ratio" | "type" | "path" | "duplicate" | "format";

export interface ZipProblem {
  kind: ZipProblemKind;
  /** The entry's name as the archive gives it; null for a problem with the whole archive. */
  path: string | null;
  reason: string;
}

export interface UnzippedFile {
  path: string;
  bytes: Uint8Array;
  packedBytes: number;
}

export interface UnzipResult {
  files: Map<string, UnzippedFile>;
  problems: ZipProblem[];
  /** Files the archive lists, unpacked or not. */
  entryCount: number;
  unpackedBytes: number;
}

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_RECORD_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;
const CENTRAL_HEADER_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
const ZIP64_MARKER = 0xffffffff;
const FLAG_ENCRYPTED = 0x1;
const FLAG_UTF8 = 0x800;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const MADE_BY_UNIX = 3;
const UNIX_TYPE_MASK = 0o170000;
const UNIX_REGULAR = 0o100000;
const UNIX_DIRECTORY = 0o040000;
/** A folder entry carries no data; more of them than files is not an archive anyone zipped by hand. */
const FOLDER_ENTRIES_PER_FILE = 2;

interface CentralEntry {
  name: string;
  flags: number;
  method: number;
  packedBytes: number;
  unpackedBytes: number;
  localOffset: number;
  isFolder: boolean;
  isLink: boolean;
}

class ZipFormatError extends Error {}

const utf8 = new TextDecoder("utf-8", { fatal: true });
/** Names without the UTF-8 flag are CP437 in the standard; ASCII names, by far the most common, read the same. */
const latin = new TextDecoder("latin1");

function findEndRecord(view: DataView): number {
  const lowest = Math.max(0, view.byteLength - END_RECORD_BYTES - MAX_COMMENT_BYTES);
  for (let offset = view.byteLength - END_RECORD_BYTES; offset >= lowest; offset--) {
    if (view.getUint32(offset, true) === END_SIGNATURE) return offset;
  }
  throw new ZipFormatError("This is not a zip file, or it is damaged.");
}

function decodeName(bytes: Uint8Array, flags: number): string {
  if (!(flags & FLAG_UTF8) && bytes.every((byte) => byte < 0x80)) return latin.decode(bytes);
  try {
    return utf8.decode(bytes);
  } catch {
    // An invalid name is refused by the path check below, which rejects the replacement character.
    return "\ufffd";
  }
}

function readCentralDirectory(archive: Uint8Array): CentralEntry[] {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  if (view.byteLength < END_RECORD_BYTES) throw new ZipFormatError("This is not a zip file, or it is damaged.");
  const end = findEndRecord(view);
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const start = view.getUint32(end + 16, true);
  if (start === ZIP64_MARKER || size === ZIP64_MARKER || count === 0xffff) throw new ZipFormatError("Zip archives over 4 GB (ZIP64) are not accepted.");
  if (start + size > end) throw new ZipFormatError("The zip file's directory is damaged.");
  const entries: CentralEntry[] = [];
  let offset = start;
  for (let index = 0; index < count; index++) {
    if (offset + CENTRAL_HEADER_BYTES > end || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) throw new ZipFormatError("The zip file's directory is damaged.");
    const madeBy = view.getUint16(offset + 4, true) >> 8;
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const packedBytes = view.getUint32(offset + 20, true);
    const unpackedBytes = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const unixMode = view.getUint32(offset + 38, true) >>> 16;
    const localOffset = view.getUint32(offset + 42, true);
    const nameEnd = offset + CENTRAL_HEADER_BYTES + nameLength;
    if (nameEnd > end) throw new ZipFormatError("The zip file's directory is damaged.");
    const name = decodeName(archive.subarray(offset + CENTRAL_HEADER_BYTES, nameEnd), flags);
    const unixType = madeBy === MADE_BY_UNIX ? unixMode & UNIX_TYPE_MASK : 0;
    const isFolder = name.endsWith("/") || unixType === UNIX_DIRECTORY;
    // Any Unix file type other than a regular file or a folder (a link, a device, a pipe) is refused.
    const isLink = unixType !== 0 && unixType !== UNIX_REGULAR && unixType !== UNIX_DIRECTORY;
    entries.push({ name, flags, method, packedBytes, unpackedBytes, localOffset, isFolder, isLink });
    offset = nameEnd + extraLength + commentLength;
  }
  return entries;
}

/** Why a name may not be unpacked, or null when it is a plain relative path inside the archive. */
export function unsafePathReason(name: string): string | null {
  if (name.includes("\\")) return "uses backslashes in its path.";
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return "has an absolute path.";
  // Control characters and an unreadable name could mean different files to different tools.
  if (/[\u0000-\u001f\u007f\ufffd]/.test(name)) return "has a name with characters that cannot be read.";
  const parts = name.replace(/\/$/, "").split("/");
  if (parts.some((part) => part === ".." || part === "." || part === "")) return "has a path that leaves the folder.";
  if (parts.some((part) => part.startsWith("."))) return "is hidden; hidden files and folders are not accepted.";
  return null;
}

const extensionOf = (name: string): string => {
  const last = name.slice(name.lastIndexOf("/") + 1);
  return last.includes(".") ? last.slice(last.lastIndexOf(".") + 1).toLowerCase() : "";
};

/** Inflates raw deflate data, stopping as soon as the output passes `cap`. Null when it does. */
async function inflateCapped(packed: Uint8Array, cap: number): Promise<Uint8Array | null> {
  const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

/** The entry's data, located through its local header, whose name and extra lengths can differ from the directory's. */
function packedData(archive: Uint8Array, entry: CentralEntry): Uint8Array {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const header = entry.localOffset;
  if (header + LOCAL_HEADER_BYTES > archive.byteLength || view.getUint32(header, true) !== LOCAL_SIGNATURE) throw new ZipFormatError(`${entry.name} is damaged in the zip file.`);
  const start = header + LOCAL_HEADER_BYTES + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
  if (start + entry.packedBytes > archive.byteLength) throw new ZipFormatError(`${entry.name} is damaged in the zip file.`);
  return archive.subarray(start, start + entry.packedBytes);
}

/** Why one entry is not unpacked before reading its data, or null when it may be. */
function entryProblem(entry: CentralEntry, limits: UnzipLimits, seen: Set<string>): ZipProblem | null {
  const path = entry.name;
  if (entry.isLink) return { kind: "path", path, reason: "is a link; links are not accepted." };
  const unsafe = unsafePathReason(path);
  if (unsafe) return { kind: "path", path, reason: unsafe };
  const folded = path.normalize("NFC").toLowerCase();
  if (seen.has(folded)) return { kind: "duplicate", path, reason: "appears twice in the zip file." };
  seen.add(folded);
  if (entry.flags & FLAG_ENCRYPTED) return { kind: "format", path, reason: "is encrypted; zip the folder without a password." };
  if (entry.method !== METHOD_STORED && entry.method !== METHOD_DEFLATE) return { kind: "format", path, reason: "is packed in a way Kaku does not read; zip it again with the usual settings." };
  if (entry.packedBytes === ZIP64_MARKER || entry.unpackedBytes === ZIP64_MARKER) return { kind: "format", path, reason: "is over 4 GB." };
  const extension = extensionOf(path);
  if (limits.allowedExtensions && !limits.allowedExtensions.has(extension)) return { kind: "type", path, reason: extension ? `.${extension} files are not allowed.` : "has no file extension, so its type is not allowed." };
  if (entry.unpackedBytes > Math.max(entry.packedBytes, 1) * limits.ratio) return { kind: "ratio", path, reason: `unpacks to more than ${limits.ratio} times its packed size.` };
  return null;
}

/** Unpacks one entry; its real size may not pass what its header declared, nor the archive's remaining room. */
async function unpackEntry(archive: Uint8Array, entry: CentralEntry, room: number, ratio: number): Promise<Uint8Array | ZipProblem> {
  const packed = packedData(archive, entry);
  const cap = Math.min(entry.unpackedBytes, room, Math.max(entry.packedBytes, 1) * ratio);
  if (entry.method === METHOD_STORED) return entry.packedBytes === entry.unpackedBytes ? packed : { kind: "format", path: entry.name, reason: "is damaged in the zip file." };
  let bytes: Uint8Array | null;
  try {
    bytes = await inflateCapped(packed, cap);
  } catch {
    return { kind: "format", path: entry.name, reason: "is damaged in the zip file." };
  }
  if (!bytes) return { kind: "ratio", path: entry.name, reason: "unpacks to more than its header says." };
  return bytes.byteLength === entry.unpackedBytes ? bytes : { kind: "format", path: entry.name, reason: "is damaged in the zip file." };
}

/**
 * Reads a zip archive within `limits`. Entries with a problem are listed in `problems` and left out of
 * `files`; a problem with the whole archive (its size, its file count, the total unpacked size, a
 * damaged directory) stops the reading, and `files` holds only what was unpacked before it.
 */
export async function unzip(archive: Uint8Array, limits: UnzipLimits): Promise<UnzipResult> {
  const result: UnzipResult = { files: new Map(), problems: [], entryCount: 0, unpackedBytes: 0 };
  const stop = (kind: ZipProblemKind, reason: string): UnzipResult => (result.problems.push({ kind, path: null, reason }), result);
  if (archive.byteLength > limits.archiveBytes) return stop("size", `The zip file is larger than ${limits.archiveBytes / 1024 / 1024} MB.`);
  let entries: CentralEntry[];
  try {
    entries = readCentralDirectory(archive);
  } catch (error) {
    if (error instanceof ZipFormatError) return stop("format", error.message);
    throw error;
  }
  const files = entries.filter((entry) => !entry.isFolder);
  result.entryCount = files.length;
  if (files.length > limits.files || entries.length > limits.files * FOLDER_ENTRIES_PER_FILE) return stop("count", `The zip file holds more than ${limits.files} files.`);
  // Declared sizes can lie low, never high, so a total over the limit stops before anything inflates.
  if (files.reduce((sum, entry) => sum + entry.unpackedBytes, 0) > limits.unpackedBytes) return stop("unpacked", `The files unpack to more than ${limits.unpackedBytes / 1024 / 1024} MB.`);
  const seen = new Set<string>();
  for (const entry of entries) {
    // A folder is checked for its path only: a hidden or escaping folder is refused like a file.
    if (entry.isFolder) {
      const unsafe = entry.isLink ? "is a link; links are not accepted." : unsafePathReason(entry.name);
      if (unsafe) result.problems.push({ kind: "path", path: entry.name, reason: unsafe });
      continue;
    }
    const problem = entryProblem(entry, limits, seen);
    if (problem) {
      result.problems.push(problem);
      continue;
    }
    let unpacked: Uint8Array | ZipProblem;
    try {
      unpacked = await unpackEntry(archive, entry, limits.unpackedBytes - result.unpackedBytes, limits.ratio);
    } catch (error) {
      if (error instanceof ZipFormatError) return stop("format", error.message);
      throw error;
    }
    if (!(unpacked instanceof Uint8Array)) {
      result.problems.push(unpacked);
      continue;
    }
    result.unpackedBytes += unpacked.byteLength;
    result.files.set(entry.name, { path: entry.name, bytes: unpacked, packedBytes: entry.packedBytes });
  }
  return result;
}
