// Media files in R2 and their rows in D1. The server picks every key, and a key never changes once
// written. Files go to R2 first and then get their row; if the row fails, the file is deleted.

import { MEDIA_LIMITS } from "../config";
import { randomId, sha256Hex } from "../lib/crypto";
import { slugify } from "../lib/paths";
import { nowIso } from "../lib/time";
import { withoutLocation } from "./location";
import { MediaError, type SniffResult, sniffMedia } from "./sniff";

export interface MediaRow {
  id: string;
  r2_key: string;
  folder: string;
  filename: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  alt: string;
  sha256: string;
  variants_json: string;
  uploaded_by: string;
  uploaded_at: string;
  trashed_at: string | null;
  /** 1 when the file as uploaded is kept beside the public one (originalKey). */
  has_original: number;
  /** 0 for a picture from before sizes were read as shown and places removed (repair.ts). */
  checked: number;
}

/** Whether a media id names a file in the library that is not in the trash. */
export async function isInLibrary(db: D1Database, mediaId: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 FROM media WHERE id = ? AND trashed_at IS NULL").bind(mediaId).first()) !== null;
}

/** Reads a request body up to the size limit, counting bytes as they stream in. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, maxBytes: number = MEDIA_LIMITS.maxBytes, length: string | null = null): Promise<Uint8Array> {
  if (!body) throw new MediaError("The upload was empty.");
  const reader = body.getReader();
  // A trusted limit, never a trusted Content-Length. A mismatch switches to
  // the counted path without dropping the prefix or accepting extra bytes.
  const declared = Number(length);
  let buffer = Number.isSafeInteger(declared) && declared > 0 && declared <= maxBytes ? new Uint8Array(declared) : null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new MediaError(`Files may be at most ${Math.round(maxBytes / 1024 / 1024)} MB.`);
    }
    if (buffer && total <= buffer.length) buffer.set(value, total - value.length);
    else {
      if (buffer) chunks.push(buffer.subarray(0,total - value.length));
      buffer = null;
      chunks.push(value);
    }
  }
  if (total === 0) throw new MediaError("The upload was empty.");
  if (buffer) return buffer.subarray(0,total);
  if (chunks.length === 1) return chunks[0]!;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) bytes.set(chunk, offset), (offset += chunk.byteLength);
  return bytes;
}

/**
 * The R2 prefix for an upload. Uploads into an entry go under its section and slug, Media uploads
 * under the month. Each part is reduced to lowercase slug characters, so a key never needs escaping.
 */
export function keyPrefix(place: { kind: "library" } | { kind: "home" } | { kind: "projects" } | { kind: "entry"; type: string; slug: string }, now: Date = new Date()): string {
  if (place.kind === "library") return `media/library/${now.toISOString().slice(0, 7)}/`;
  if (place.kind === "home") return "media/home/";
  if (place.kind === "projects") return "media/projects/";
  return `media/${place.type}s/${slugify(place.slug, 120) || "untitled"}/`;
}

/**
 * A readable, unique file name: the uploaded name as a slug plus a 128-bit random suffix. Media is
 * served without a sign-in check, so the suffix is what keeps a draft's images from being found by
 * guessing addresses; it also makes two uploads with the same name never share a key.
 */
export function fileKey(prefix: string, filename: string, extension: string): string {
  const stem = slugify(filename.replace(/\.[A-Za-z0-9]{1,5}$/, ""), 60) || "file";
  return `${prefix}${stem}-${randomId()}.${extension}`;
}

export const folderOf = (prefix: string): string => prefix.replace(/^media\//, "").replace(/\/$/, "");

export const httpMetadata = (sniffed: SniffResult, filename: string): R2HTTPMetadata => ({
  contentType: sniffed.mime,
  cacheControl: "public, max-age=31536000, immutable",
  ...(sniffed.kind === "pdf" ? { contentDisposition: `attachment; filename="${slugify(filename, 60) || "file"}.pdf"` } : {}),
});

/**
 * Where the file as uploaded is kept when the public one differs from it. No row has this key, so no address opens it
 * (serve.ts), and the sweep and the purge treat it as part of its file (cleanup.ts).
 */
export const originalKey = (key: string): string => `${key}.original`;

/** Stores an upload. A photo is shown without the place it was taken, and the file as uploaded is kept for the admin. */
export async function storeUpload(env: Env, bytes: Uint8Array, filename: string, prefix: string, userId: string): Promise<MediaRow> {
  const sniffed = sniffMedia(bytes);
  const key = fileKey(prefix, filename, sniffed.extension);
  const cleaned = sniffed.kind === "pdf" ? null : withoutLocation(bytes);
  const shown = cleaned ?? bytes;
  if (cleaned) await env.MEDIA.put(originalKey(key), bytes, { httpMetadata: { contentType: sniffed.mime } });
  await env.MEDIA.put(key, shown, { httpMetadata: httpMetadata(sniffed, filename) });
  const row: MediaRow = {
    id: randomId(),
    r2_key: key,
    folder: folderOf(prefix),
    filename: filename.slice(0, 200),
    mime: sniffed.mime,
    bytes: bytes.byteLength,
    width: sniffed.width,
    height: sniffed.height,
    alt: "",
    sha256: await sha256Hex(shown),
    variants_json: "[]",
    uploaded_by: userId,
    uploaded_at: nowIso(),
    trashed_at: null,
    has_original: cleaned ? 1 : 0,
    checked: 1,
  };
  try {
    await env.DB.prepare("INSERT INTO media (id, r2_key, folder, filename, mime, bytes, width, height, alt, sha256, variants_json, uploaded_by, uploaded_at, has_original, checked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(row.id, row.r2_key, row.folder, row.filename, row.mime, row.bytes, row.width, row.height, row.alt, row.sha256, row.variants_json, row.uploaded_by, row.uploaded_at, row.has_original, row.checked)
      .run();
  } catch (error) {
    await env.MEDIA.delete([key, originalKey(key)]);
    throw error;
  }
  return row;
}

/** The key of a resized WebP copy, next to its original. */
export const variantKey = (originalKey: string, width: number): string => `${originalKey.replace(/\.[a-z0-9]+$/, "")}-${width}.webp`;

/**
 * Stores a browser-made WebP copy at one of the fixed widths. The copy must be a WebP no wider than
 * asked for and no wider than the original, so a copy cannot be used to slip in a different file.
 */
export async function storeVariant(env: Env, media: MediaRow, width: number, bytes: Uint8Array): Promise<number[]> {
  if (!(MEDIA_LIMITS.variantWidths as readonly number[]).includes(width)) throw new MediaError("That size is not used.");
  if (!media.width || media.mime === "application/pdf") throw new MediaError("Only images have sized copies.");
  const sniffed = sniffMedia(bytes);
  if (sniffed.kind !== "webp" || (sniffed.width ?? 0) > width || (sniffed.width ?? 0) > media.width) throw new MediaError("A sized copy must be a WebP no wider than its size.");
  await env.MEDIA.put(variantKey(media.r2_key, width), bytes, { httpMetadata: httpMetadata(sniffed, media.filename) });
  const widths = [...new Set([...(JSON.parse(media.variants_json) as number[]), width])].sort((a, b) => b - a);
  await env.DB.prepare("UPDATE media SET variants_json = ? WHERE id = ?").bind(JSON.stringify(widths), media.id).run();
  return widths;
}

/**
 * Deletes a trashed file and its sized copies. The row goes first, and only while the file is still trashed and unused:
 * a file restored and picked again after the purge listed it keeps its row and its stored objects.
 * When the object delete fails, the row is put back so the next purge tries again.
 */
export async function purgeMedia(env: Env, media: Pick<MediaRow, "id" | "r2_key">, trashedBefore: string): Promise<void> {
  // The cutoff is checked again here: a file restored and trashed again since the listing starts a new 30 days.
  const claimed = await env.DB.prepare("DELETE FROM media WHERE id = ? AND trashed_at < ? AND NOT EXISTS (SELECT 1 FROM media_refs WHERE media_id = media.id) RETURNING *").bind(media.id, trashedBefore).first<Record<string, unknown>>();
  if (!claimed) return;
  // Every size is deleted, not only those listed: a sized copy uploaded after the listing has no row of its own.
  try {
    await env.MEDIA.delete([media.r2_key, originalKey(media.r2_key), ...MEDIA_LIMITS.variantWidths.map((width) => variantKey(media.r2_key, width))]);
  } catch (error) {
    // The row comes back, still trashed, so the next purge retries the objects rather than leaving
    // them to the orphan sweep, which reaches only so many objects per run.
    const columns = Object.keys(claimed);
    await env.DB.prepare(`INSERT INTO media (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")}) ON CONFLICT (id) DO NOTHING`).bind(...columns.map((column) => claimed[column])).run();
    throw error;
  }
}
