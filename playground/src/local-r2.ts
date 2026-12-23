// R2's interface over a Durable Object's own SQLite, with the parts Kaku uses. The sample pictures
// are the same for every copy, so they are read from the Worker's static files and never copied.

import { randomId } from "../../src/lib/crypto";

const SAMPLE_PREFIX = "media/library/sample/";
export const sampleKey = (name: string): string => `${SAMPLE_PREFIX}${name}.webp`;
const LIST_LIMIT = 1000;

type ObjectRow = {
  key: string;
  body: ArrayBuffer;
  metadata_json: string;
  etag: string;
  uploaded_at: number;
};

export const OBJECTS_TABLE = "CREATE TABLE playground_objects (key TEXT PRIMARY KEY, body BLOB NOT NULL, metadata_json TEXT NOT NULL, etag TEXT NOT NULL, uploaded_at INTEGER NOT NULL);";

type Head = Omit<ObjectRow, "body">;

function head(row: Head) {
  const httpMetadata = JSON.parse(row.metadata_json) as R2HTTPMetadata;
  return {
    key: row.key,
    etag: row.etag,
    httpEtag: `"${row.etag}"`,
    uploaded: new Date(row.uploaded_at),
    httpMetadata,
    writeHttpMetadata(headers: Headers): void {
      if (httpMetadata.contentType) headers.set("Content-Type", httpMetadata.contentType);
      if (httpMetadata.cacheControl) headers.set("Cache-Control", httpMetadata.cacheControl);
      if (httpMetadata.contentDisposition) headers.set("Content-Disposition", httpMetadata.contentDisposition);
    },
  };
}

function withBody(row: ObjectRow) {
  const response = new Response(row.body);
  return { ...head(row), size: row.body.byteLength, body: response.body, json: () => response.json(), text: () => response.text(), arrayBuffer: () => response.arrayBuffer() };
}

const notModified = (condition: Headers | R2Conditional | undefined, etag: string): boolean => condition instanceof Headers && condition.get("If-None-Match") === `"${etag}"`;

const toBuffer = (body: string | Uint8Array): Uint8Array => (typeof body === "string" ? new TextEncoder().encode(body) : body);

export function localR2(storage: DurableObjectStorage, assets: Fetcher): R2Bucket {
  const { sql } = storage;
  const stored = (key: string) => sql.exec<ObjectRow>("SELECT * FROM playground_objects WHERE key = ?", key).toArray()[0];

  async function sample(key: string): Promise<ObjectRow | undefined> {
    if (!key.startsWith(SAMPLE_PREFIX)) return undefined;
    const name = key.slice(SAMPLE_PREFIX.length);
    const response = await assets.fetch(new Request(`https://assets.invalid/_playground/media/${name}`));
    if (!response.ok) return undefined;
    return { key, body: await response.arrayBuffer(), metadata_json: JSON.stringify({ contentType: "image/webp" }), etag: name, uploaded_at: 0 };
  }

  const bucket = {
    async get(key: string, options: { onlyIf?: Headers | R2Conditional } = {}) {
      const row = stored(key) ?? (await sample(key));
      if (!row) return null;
      return notModified(options.onlyIf, row.etag) ? head(row) : withBody(row);
    },
    async head(key: string) {
      const row = stored(key) ?? (await sample(key));
      return row ? head(row) : null;
    },
    async put(key: string, body: string | Uint8Array, options: { httpMetadata?: R2HTTPMetadata; onlyIf?: { etagMatches?: string } } = {}) {
      const expected = options.onlyIf?.etagMatches;
      if (expected !== undefined && stored(key)?.etag !== expected) return null;
      const row = { key, metadata_json: JSON.stringify(options.httpMetadata ?? {}), etag: randomId(), uploaded_at: Date.now() };
      sql.exec("INSERT OR REPLACE INTO playground_objects (key, body, metadata_json, etag, uploaded_at) VALUES (?, ?, ?, ?, ?)", key, toBuffer(body).slice().buffer as ArrayBuffer, row.metadata_json, row.etag, row.uploaded_at);
      return head(row);
    },
    async delete(keys: string | string[]) {
      for (const key of [keys].flat()) sql.exec("DELETE FROM playground_objects WHERE key = ?", key);
    },
    async list({ prefix = "", cursor = "", limit = LIST_LIMIT }: { prefix?: string; cursor?: string; limit?: number } = {}) {
      const rows = sql
        .exec<Head>("SELECT key, metadata_json, etag, uploaded_at FROM playground_objects WHERE key > ? AND substr(key, 1, ?) = ? ORDER BY key LIMIT ?", cursor, prefix.length, prefix, limit + 1)
        .toArray();
      const objects = rows.slice(0, limit).map(head);
      const truncated = rows.length > limit;
      return { objects, truncated, ...(truncated ? { cursor: objects.at(-1)?.key } : {}), delimitedPrefixes: [] };
    },
  };
  // Kaku uses only these five methods with these options; multipart, ranges and checksums are not there.
  return bucket as unknown as R2Bucket;
}
