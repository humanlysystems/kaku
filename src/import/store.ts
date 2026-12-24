// Where a prepared import waits between the upload and the run. The items go to R2 in chunks of
// IMPORT_LIMITS.itemsPerTask, so each queue message reads only the chunk it works on; the rest of the
// file (authors, categories, what was skipped) is one small object; pictures packed in a zip export
// are stored one object each. Everything under imports/<id>/ is deleted when the run finishes.

import { IMPORT_LIMITS } from "../config";
import { type PreparedExport, type PreparedItem } from "./model";

const importPrefix = (id: string): string => `imports/${id}/`;
const metaKey = (id: string): string => `${importPrefix(id)}meta.json`;
const chunkKey = (id: string, chunk: number): string => `${importPrefix(id)}items/${chunk}.json`;
const packedKey = (id: string, index: number): string => `${importPrefix(id)}packed/${index}`;

export type ImportMeta = Omit<PreparedExport, "items">;

/** Stores a prepared export and returns its meta (with the R2 key of each packed picture). */
export async function storePrepared(env: Env, id: string, prepared: Omit<PreparedExport, "packedImages">, packed: ReadonlyMap<string, Uint8Array>): Promise<ImportMeta> {
  const packedImages: Record<string, string> = {};
  let index = 0;
  for (const [address, bytes] of packed) {
    const key = packedKey(id, index++);
    await env.MEDIA.put(key, bytes);
    packedImages[address] = key;
  }
  const { items, ...rest } = prepared;
  for (let chunk = 0; chunk * IMPORT_LIMITS.itemsPerTask < items.length; chunk++) {
    await env.MEDIA.put(chunkKey(id, chunk), JSON.stringify(items.slice(chunk * IMPORT_LIMITS.itemsPerTask, (chunk + 1) * IMPORT_LIMITS.itemsPerTask)));
  }
  const meta: ImportMeta = { ...rest, packedImages };
  await env.MEDIA.put(metaKey(id), JSON.stringify(meta));
  return meta;
}

export async function readMeta(env: Env, id: string): Promise<ImportMeta | null> {
  const object = await env.MEDIA.get(metaKey(id));
  return object ? ((await object.json()) as ImportMeta) : null;
}

/** The items of one chunk; empty when the chunk is gone. */
export async function readChunk(env: Env, id: string, chunk: number): Promise<PreparedItem[]> {
  const object = await env.MEDIA.get(chunkKey(id, chunk));
  return object ? ((await object.json()) as PreparedItem[]) : [];
}

export async function readPacked(env: Env, key: string): Promise<Uint8Array | null> {
  const object = await env.MEDIA.get(key);
  return object ? new Uint8Array(await object.arrayBuffer()) : null;
}

/** Deletes every object an import stored, in pages of a thousand keys as R2's list returns them. */
export async function deletePrepared(env: Env, id: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await env.MEDIA.list({ prefix: importPrefix(id), ...(cursor ? { cursor } : {}) });
    if (page.objects.length > 0) await env.MEDIA.delete(page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

/**
 * Deletes an import that never started, with what it stored. Returns false when Start won the race:
 * the guarded delete then removed nothing, and the stored file stays for the run that needs it.
 */
export async function forgetReadyImport(env: Env, id: string): Promise<boolean> {
  const [, removed] = await env.DB.batch([
    env.DB.prepare("DELETE FROM import_items WHERE import_id = ? AND EXISTS (SELECT 1 FROM imports WHERE id = ? AND status = 'ready')").bind(id, id),
    env.DB.prepare("DELETE FROM imports WHERE id = ? AND status = 'ready'").bind(id),
  ]);
  if (!removed?.meta.changes) return false;
  await deletePrepared(env, id);
  return true;
}
