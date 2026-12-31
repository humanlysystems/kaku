// Persistent sorted leaves. Updating one record replaces its leaf and the
// directory, never the remaining leaves. Counts support rank and page lookup.
export type Reader = <T extends object>(key: string) => Promise<T>;
export type Put = (data: object) => Promise<string>;
export type Row<T> = [string, T];
export interface Leaf { first: string; size: number; key: string }
export type Table = Leaf[];
export const sizeOf = (table: Table) => table.reduce((n, block) => n + block.size, 0);

function floor(table: Table, key: string) {
  let lo = 0, hi = table.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (table[mid]!.first <= key) lo = mid;
    else hi = mid;
  }
  return lo;
}

export async function getRow<T>(table: Table, key: string, read: Reader): Promise<T | undefined> {
  const block = table[floor(table, key)];
  if (!block || key < block.first) return;
  return (await read<Row<T>[]>(block.key)).find(([id]) => id === key)?.[1];
}

export async function sliceRows<T>(table: Table, offset: number, count: number, read: Reader) {
  const out: Row<T>[] = [];
  for (const block of table) {
    if (count <= 0) break;
    if (offset >= block.size) { offset -= block.size; continue; }
    const rows = await read<Row<T>[]>(block.key);
    const part = rows.slice(offset, offset + count);
    out.push(...part);
    count -= part.length;
    offset = 0;
  }
  return out;
}

export async function rank(table: Table, key: string, read: Reader) {
  const i = floor(table, key);
  const block = table[i];
  if (!block) return -1;
  const offset = (await read<Row<unknown>[]>(block.key)).findIndex(([id]) => id === key);
  return offset < 0 ? -1 : sizeOf(table.slice(0, i)) + offset;
}

export async function updateRows<T>(base: Table, edits: Map<string, T | null>, read: Reader, put: Put, limit = 512): Promise<Table> {
  if (!edits.size) return base;
  const groups = new Map<number, Row<T | null>[]>();
  for (const [key, value] of edits) {
    const index = floor(base, key);
    const group = groups.get(index) ?? [];
    group.push([key, value]);
    groups.set(index, group);
  }
  const result = [...base];
  // Descending splices keep earlier positions valid when a block splits.
  for (const [index, changes] of [...groups].sort(([a], [b]) => b - a)) {
    const prior = base[index];
    const data = new Map(prior ? await read<Row<T>[]>(prior.key) : []);
    for (const [key, value] of changes) {
      if (value === null) data.delete(key);
      else data.set(key, value);
    }
    const rows = [...data].sort(([a], [b]) => a < b ? -1 : 1);
    const leaves: Table = [];
    // Divide overflowing leaves evenly so repeated prepends stay cheap.
    const step = rows.length ? Math.ceil(rows.length / Math.ceil(rows.length / limit)) : 1;
    // Count bytes too. A run of long articles must never turn a single
    // homepage read into a multi-megabyte fetch for unrelated articles.
    const emit = async (part: Row<T>[]): Promise<void> => {
      if (part.length > 1 && new TextEncoder().encode(JSON.stringify(part)).length > 256 * 1024) {
        const half = Math.ceil(part.length / 2);
        await emit(part.slice(0, half));
        await emit(part.slice(half));
        return;
      }
      leaves.push({ first: part[0]![0], size: part.length, key: await put(part) });
    };
    for (let at = 0; at < rows.length; at += step) await emit(rows.slice(at, at + step));
    result.splice(index, 1, ...leaves);
  }
  return result;
}
