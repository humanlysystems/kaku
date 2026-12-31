// Initial conversion and repair use the very same index writer as a publish.
// Read a bounded, keyset-paginated batch of frozen posts. Each checkpoint names
// immutable R2 leaves and the last included ID. It is never a public pointer.
import { settleEntries } from "./state";
import { readInput } from "./build";
import { updateCatalog, type Catalog } from "./catalog";
import type { ContentIndex } from "./snapshot";
import type { Put, Reader } from "./blocks";
import { RENDERER_REVISION } from "../../themes/revision.generated";

const SCAN = 512;
const PAGE = "SELECT substr(s.key,7) AS id, length(CAST(p.data_json AS BLOB)) AS bytes FROM published_state s JOIN entry_publications p ON p.id=json_extract(s.value_json,'$') JOIN entries e ON e.id=substr(s.key,7) WHERE s.key > ? AND s.key < 'entry;' AND e.type='post' ORDER BY s.key LIMIT ?";
export async function bulkRemainder(env: Env, storage: DurableObjectStorage, sequence: number, read: Reader) {
  const prior = storage.kv.get<string>(checkpoint);
  const resume = prior ? await read<Progress>(prior) : null;
  if (resume?.sequence === sequence && resume.renderer === RENDERER_REVISION) return resume.remainder;
  const db = env.DB;
  await settleEntries(db);
  if (!await db.prepare("SELECT 1 FROM published_state WHERE key >= 'entry:' AND key < 'entry;' LIMIT 1 OFFSET 4096").first()) return;
  const other = await db.prepare("SELECT substr(s.key,7) AS id FROM published_state s JOIN entries e ON e.id=substr(s.key,7) WHERE s.key >= 'entry:' AND s.key < 'entry;' AND e.type != 'post'").all<{id: string}>();
  return other.results.map((item) => item.id);
}

interface Progress { remainder: string[]; sequence: number; renderer: string; last: string; catalog: Catalog }
const checkpoint = "post-collection-progress";

export async function buildPosts(env: Env, storage: DurableObjectStorage, sequence: number, remainder: string[], index: ContentIndex, read: Reader, put: Put, over: () => boolean) {
  const saved = storage.kv.get<string>(checkpoint);
  const old = saved ? await read<Progress>(saved) : null;
  const resume = old?.sequence === sequence && old.renderer === RENDERER_REVISION ? old : null;
  let last = resume?.last ?? "";
  let catalog = resume?.catalog ?? index.catalog!;
  let pages = 0;
  do {
    const rows = (await env.DB.prepare(PAGE).bind("entry:" + last, SCAN).all<{ id: string; bytes: number }>()).results;
    const ids: string[] = [];
    let bytes = 0;
    for (const row of rows) {
      if (ids.length && bytes + row.bytes > 2 * 1024 * 1024) break;
      ids.push(row.id);
      bytes += row.bytes;
    }
    if (!ids.length) return catalog;
    const input = await readInput(env, null, null, ids);
    if (input.appliedSeq !== sequence || input.entries.length !== ids.length) throw new Error("Changed bulk snapshot");
    const current = { ...index, context: catalog.updated ?? index.context, catalog };
    catalog = await updateCatalog(current, { ...input, entries: [] }, input, ids, read, put);
    catalog.bulk = true;
    last = ids.at(-1)!;
    if (ids.length === rows.length && rows.length < SCAN) return catalog;
    const key = await put({ remainder, sequence, renderer: RENDERER_REVISION, last, catalog } satisfies Progress);
    storage.kv.put(checkpoint, key);
  } while (++pages < 8 && !over());
  return null;
}
export function finishPosts(storage: DurableObjectStorage) {
  storage.kv.delete(checkpoint);
}
