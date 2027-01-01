import { MIGRATIONS } from "../.build/schema";

// Copies can outlive a Worker deployment. 1.3 created the tables through
// migration 33 together, without recording a version. New copies start empty.
const KEY = "playgroundSchema";
export function ensureSchema(storage: DurableObjectStorage): void {
  const { sql, kv } = storage;
  const latest = MIGRATIONS.at(-1)!.version;
  let version = kv.get<number>(KEY);
  if (version === latest) return;
  if (version === undefined) {
    const tables = new Set(sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('entries','reader_head')").toArray().map(row => row.name));
    version = tables.has("reader_head") ? 36 : tables.has("entries") ? 33 : 0;
  }
  if (version > latest) throw new Error("This playground copy requires a newer Worker.");
  const pending = MIGRATIONS.filter(step => step.version > version).map(step => step.sql);
  storage.transactionSync(() => {
    if (pending.length) sql.exec(pending.join("\n"));
    kv.put(KEY, latest);
  });
}
