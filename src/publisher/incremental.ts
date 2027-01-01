// The range starts at the active R2 receipt, not the last D1 operation.
// A retry after a crash therefore includes every operation still invisible.
import { RENDERER_REVISION } from "../../themes/revision.generated";
import { readInput, readStoredList } from "./build";
import { needsIndex } from "./bulk";
import { updateCatalog } from "./catalog";
import type { Put, Reader } from "./blocks";
import type { LivePointer } from "./pointer";
import type { SiteOp } from "./ops";
import { packsFor, type ContentContext, type ContentIndex } from "./snapshot";
import type { BuildInput } from "../render/input";

export interface Increment {
  index: ContentIndex;
  before: BuildInput;
  after: BuildInput;
  ids: string[];
  design?: import("./snapshot").Design;
  directory?: string;
}

export async function increment(env: Env, pointer: LivePointer, applied: number, read: Reader): Promise<Increment | null> {
  if (
    !pointer.versionId ||
    !pointer.contentId ||
    pointer.appliedSeq === undefined ||
    pointer.appliedSeq >= applied ||
    pointer.drawnBy !== RENDERER_REVISION
  )
    return null;
  const { results } = await env.DB.prepare("SELECT payload_json FROM site_ops WHERE seq > ? AND seq <= ? ORDER BY seq LIMIT 65")
    .bind(pointer.appliedSeq, applied)
    .all<{ payload_json: string }>();
  if (!results.length || results.length > 64) return null;
  const changed = new Set<string>();
  let title = false;
  for (const row of results) {
    const op = JSON.parse(row.payload_json) as SiteOp;
    if (op.kind === "settings" && op.titleOnly) title = true;
    else if (op.kind === "publish" || op.kind === "due_publish" || op.kind === "unpublish") changed.add(op.entryId);
    else if (!["schedule", "cancel_schedule", "menus"].includes(op.kind) && !(op.kind === "settings" && op.designOnly)) return null;
  }
  if (!title && !changed.size) return null;
  const base = await readStoredList(env, pointer.versionId);
  const index = base?.content;
  if (!index?.catalog) return null;
  const ids = [...changed];
  if (index.catalog.indexed) {
    // Backups reference publications by ID. No article text, comments or
    // profile data has to cross the database boundary for an indexed root.
    const after = await readInput(env, null, null, []);
    if (after.origin !== pointer.origin || after.appliedSeq !== applied) return null;
    return { index, ids, before: after, after, design: base?.design, directory: base?.design?.directory };
  }
  if (ids.length && (await needsIndex(env.DB))) return null;
  const [context, packs, after] = await Promise.all([
    read<ContentContext>(index.context),
    packsFor(index, changed, read),
    readInput(env, null, null, ids),
  ]);
  const before = {
    ...context.shared,
    ...base?.design?.input,
    entries: packs.flatMap((p) => p.entries),
    authors: Object.assign({}, ...packs.map((p) => p.authors)),
    media: Object.assign({}, ...packs.map((p) => p.media)),
  };
  if (after.origin !== before.origin || after.appliedSeq !== applied) return null;
  for (const entry of [...before.entries, ...after.entries]) if (entry.type !== "post" || !entry.section) return null;
  if (ids.length && !before.entries.length && !after.entries.length) return null;
  return { index, ids, before, after, design: base?.design, directory: base?.design?.directory };
}

export async function patch(change: Increment, read: Reader, put: Put) {
  const { index, before, after, ids } = change;
  return ids.length ? updateCatalog(index, before, after, ids, read, put) : index.catalog!;
}
