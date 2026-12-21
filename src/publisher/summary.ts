// What a site version changed, for Settings › Site versions: a one-line summary worked out from the
// site operations it applied, and the paths Make live would add, remove or change. Both read only
// what is already recorded (site_ops, publications, version lists), so neither touches a build.

import type { VersionList } from "./version";

/** Theme files are content-named, so their paths change with every theme edit and say nothing to a reader. */
const THEME_FILE_PREFIX = "/_kaku/site/";
/** A version that applied more operations than this is summarised by count alone. */
const OPS_READ = 200;

interface VersionRow {
  id: string;
  generation: number;
  applied_seq: number;
}

interface OpRow {
  kind: string;
  payload_json: string;
}

interface OpPayload {
  entryId?: string;
  publicationId?: string;
  siteVersionId?: string;
  locations?: string[];
}

/** Operations that only move a schedule change nothing visitors see, so the summary leaves them out. */
const SILENT_KINDS = new Set(["schedule", "cancel_schedule"]);

const quoted = (title: string | undefined): string => `“${title?.trim() || "Untitled"}”`;

async function titlesById(db: D1Database, sql: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { results } = await db.prepare(sql).bind(JSON.stringify(ids)).all<{ id: string; title: string | null }>();
  return new Map(results.map((row) => [row.id, row.title ?? ""]));
}

/** The sentence for one operation; identical sentences count once, such as two comment changes on one post. */
function describe(op: OpRow, payload: OpPayload, publicationTitles: Map<string, string>, entryTitles: Map<string, string>, generations: Map<string, number>): string {
  switch (op.kind) {
    case "publish":
    case "due_publish":
      return `Published ${quoted(publicationTitles.get(payload.publicationId ?? ""))}`;
    case "unpublish":
      return `Unpublished ${quoted(entryTitles.get(payload.entryId ?? ""))}`;
    case "comments":
      return `Comments on ${quoted(entryTitles.get(payload.entryId ?? ""))}`;
    case "settings":
      return "Settings changed";
    case "menus":
      return payload.locations?.length === 1 ? `Changed the ${payload.locations[0]} menu` : "Menus changed";
    case "make_live": {
      const generation = generations.get(payload.siteVersionId ?? "");
      return generation ? `Made v${generation} live` : "Made an earlier version live";
    }
    default:
      return "Rebuilt";
  }
}

const parsePayload = (json: string): OpPayload => {
  try {
    return JSON.parse(json) as OpPayload;
  } catch {
    return {};
  }
};

/**
 * The summary of one site version: the operations after the previous version that went live, up to
 * and including its own applied_seq. A failed build's operations are carried by the next version that
 * went live, so they are counted there.
 */
export async function summarizeVersion(db: D1Database, version: VersionRow): Promise<string> {
  const previous = await db
    .prepare("SELECT MAX(applied_seq) AS seq FROM site_versions WHERE status IN ('live', 'replaced') AND generation < ?")
    .bind(version.generation)
    .first<{ seq: number | null }>();
  const { results: ops } = await db
    .prepare("SELECT kind, payload_json FROM site_ops WHERE seq > ? AND seq <= ? ORDER BY seq LIMIT ?")
    .bind(previous?.seq ?? 0, version.applied_seq, OPS_READ)
    .all<OpRow>();
  const shown = ops.filter((op) => !SILENT_KINDS.has(op.kind)).map((op) => ({ op, payload: parsePayload(op.payload_json) }));
  if (!shown.length) return "Rebuilt";
  if (shown.length >= OPS_READ) return `${shown.length}+ changes`;
  const ids = (key: keyof OpPayload) => [...new Set(shown.map(({ payload }) => payload[key]).filter((id): id is string => typeof id === "string"))];
  const [publicationTitles, entryTitles, generationRows] = await Promise.all([
    titlesById(db, "SELECT id, json_extract(data_json, '$.title') AS title FROM entry_publications WHERE id IN (SELECT value FROM json_each(?))", ids("publicationId")),
    titlesById(db, "SELECT id, title FROM entries WHERE id IN (SELECT value FROM json_each(?))", ids("entryId")),
    titlesById(db, "SELECT id, CAST(generation AS TEXT) AS title FROM site_versions WHERE id IN (SELECT value FROM json_each(?))", ids("siteVersionId")),
  ]);
  const generations = new Map([...generationRows].map(([id, generation]) => [id, Number(generation)]));
  const sentences = [...new Set(shown.map(({ op, payload }) => describe(op, payload, publicationTitles, entryTitles, generations)))];
  return sentences.length === 1 ? sentences[0]! : `${sentences.length} changes`;
}

/** A listed site version, as the list endpoint reads it. */
export interface ListedVersion extends VersionRow {
  status: string;
  summary: string | null;
}

/**
 * Fills in and stores the summary of each version that went live and has none yet. A summary is
 * written once (only while the column is still empty), so later pruning never rewrites it.
 */
export async function fillSummaries<T extends ListedVersion>(db: D1Database, versions: T[]): Promise<T[]> {
  const missing = versions.filter((version) => version.summary === null && (version.status === "live" || version.status === "replaced"));
  if (!missing.length) return versions;
  const computed = new Map<string, string>();
  for (const version of missing) computed.set(version.id, await summarizeVersion(db, version));
  await db.batch([...computed].map(([id, summary]) => db.prepare("UPDATE site_versions SET summary = ? WHERE id = ? AND summary IS NULL").bind(summary, id)));
  return versions.map((version) => (computed.has(version.id) ? { ...version, summary: computed.get(version.id)! } : version));
}

export interface VersionDiff {
  /** On the site after Make live but not now. */
  added: string[];
  /** On the site now but gone after Make live. */
  removed: string[];
  /** On the site in both, with different content or a different redirect. */
  changed: string[];
}

/** What making `target` live changes compared with `live`; with no live version every path is added. */
export function diffVersionLists(live: VersionList | null, target: VersionList): VersionDiff {
  const shape = (list: VersionList | null): Map<string, string> => {
    const out = new Map<string, string>();
    if (!list) return out;
    for (const [path, object] of Object.entries(list.paths)) if (!path.startsWith(THEME_FILE_PREFIX)) out.set(path, `object:${object.key}`);
    for (const [path, redirect] of Object.entries(list.redirects)) out.set(path, `redirect:${redirect.code}:${redirect.to}`);
    return out;
  };
  const before = shape(live);
  const after = shape(target);
  const diff: VersionDiff = { added: [], removed: [], changed: [] };
  for (const [path, value] of after) {
    const now = before.get(path);
    if (now === undefined) diff.added.push(path);
    else if (now !== value) diff.changed.push(path);
  }
  for (const path of before.keys()) if (!after.has(path)) diff.removed.push(path);
  for (const list of Object.values(diff)) list.sort();
  return diff;
}
