// The public database stores routes and ordering, never a draft or a second
// copy of an article body. Old releases continue to use their frozen inputs.
import { MEMORY } from "../config";
import { projectIconId } from "../content/entries";
import { bodyText, readBody } from "../content/body";
import { noteLabel } from "../content/note";
import { slugHolders, termSlug } from "../lib/term-slugs";
import { tagPath } from "../lib/paths";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import type { PublicationData } from "../render/input";
import { hasOwnPage, parseFields } from "../render/entry-fields";
import { NO_VIDEOS, videosInBody } from "../render/videos";
import { searchTools } from "../search/tools";
import { searchText } from "../search/index";
import { RENDERER_REVISION } from "../../themes/revision.generated";
import { HELD_FROM_SQL } from "./holds";
import type { SiteOp } from "./ops";
import { PROJECT_POSITION, readInput } from "./build";

export interface ReaderHead {
  slot: string;
  seq: number;
  revision: string;
  changed: string;
  settings: string;
  menus: string;
  parsedSettings?: import("../render/input").BuildInput["settings"];
  admin: string;
  origin: string;
  renderer: string;
  videos: number;
  video_date: string | null;
}
export const readerHead = (db: D1Database) => db.prepare("SELECT * FROM reader_head WHERE id=1").first<ReaderHead>();

// Use the same extractor as the built-in search page. Section names and
// display dates are applied at read time so a settings change never reindexes.
const tools = searchTools();
type Copy = PublicationData & { publicationId: string };

function rowsFor(copies: Copy[], holders: ReadonlyMap<string, string>, paths = new Map<string, string>()) {
  function pathFor(name: string) {
    const known = paths.get(name);
    if (known) return known;
    const path = tagPath(termSlug("tag", name, holders));
    paths.set(name, path);
    return path;
  }
  return copies.map((copy) => {
    const lists = new Map<string, [number, string?]>();
    if (copy.type === "post" || copy.type === "note") lists.set("feed", [0]);
    if (copy.type === "note") lists.set("/notes", [copy.pinned ? 0 : 1]);
    if (copy.type === "post" && copy.author_id) lists.set("author:" + copy.author_id, [0]);
    if (copy.type === "project") {
      lists.set("projects", [copy.menu_order]);
      const status = parseFields(copy.fields_json).status;
      if (status !== "paused" && status !== "archived") lists.set("active-projects", [copy.menu_order]);
    } else if (copy.section) lists.set(copy.section, [copy.pinned ? 0 : 1]);
    if (copy.type !== "page") for (const name of copy.tags) lists.set(pathFor(name), [0, name]);
    let video = NO_VIDEOS;
    const standalone = hasOwnPage({ type: copy.type, fields: parseFields(copy.fields_json) });
    let words = null;
    if (standalone) {
      const body = readBody(copy.body_json);
      if (/youtu|vimeo/i.test(copy.body_json)) video = videosInBody(body);
      const title = copy.type === "note" ? noteLabel(body) || "Note" : copy.title || "Untitled";
      const section = copy.type === "note" ? "Notes" : copy.type === "page" ? "Page" : copy.type === "project" ? "Projects" : "";
      words = JSON.stringify({
        t: title,
        p: copy.path,
        s: section,
        d: "",
        ...searchText(title, copy.subtitle, copy.excerpt, bodyText(body), copy.tags),
        tw: tools.stemsOf(title, 256),
      });
    }
    return [
      copy.entryId,
      copy.publicationId,
      copy.path,
      copy.type,
      copy.section,
      copy.published_at,
      copy.updated_at,
      copy.pinned,
      Number(standalone),
      Number(video.youtube),
      Number(video.vimeo),
      Array.from(lists, ([key, values]) => [key, ...values]),
      words,
      copy.cover_media_id ?? (copy.type === "project" ? projectIconId(copy.fields_json) : null),
    ];
  });
}

const providers = (slot: string) => `(EXISTS(SELECT 1 FROM reader_entries WHERE slot=${slot} AND youtube=1)
  + 2*EXISTS(SELECT 1 FROM reader_entries WHERE slot=${slot} AND vimeo=1))`;
const columns = Array.from({ length: 14 }, (_, n) => "json_extract(r.value,'$[" + n + "]')").join(",");
const insertRows = (db: D1Database, rows: unknown[], slot: string, condition: string, ...binds: string[]) =>
  db.prepare(`INSERT INTO reader_entries SELECT NULL,${slot},${columns} FROM json_each(?) r WHERE ${condition}`).bind(JSON.stringify(rows), ...binds);

const active = "(SELECT slot FROM reader_head WHERE id=1)";
const accepted = "EXISTS (SELECT 1 FROM reader_head WHERE id=1 AND revision=?)";

// These statements execute inside the guarded editor transaction. A gap (an
// import, restore, or migration) leaves the whole group to the checkpoint job.
// A unique job nonce prevents a rejected/repeated operation changing any rows.
export function readerWrite(
  db: D1Database,
  op: SiteOp,
  job: string,
  now: string,
  copy?: PublicationData,
  heldTagSlugs?: Record<string, string>,
  sharedKey?: string,
) {
  if (op.kind === "make_live" || op.kind === "rebuild" || op.kind === "order" || ((op.kind === "publish" || op.kind === "due_publish") && !copy))
    return [];
  const edits: string[] = [];
  const values: string[] = [];
  if (op.kind === "settings") {
    // Pagination, home blocks and section layouts are interpreted at read time.
    const readingOnly = op.groups?.length === 1 && op.groups[0] === "reading";
    if (!readingOnly && !op.designOnly && !op.titleOnly && !op.groups?.includes("appearance")) return [];
    const groups = op.groups ?? Object.keys(op.settings);
    const pairs: string[] = [];
    for (const name of groups)
      if (Object.hasOwn(op.settings, name)) {
        pairs.push("?,json(?)");
        values.push("$." + name, JSON.stringify(op.settings[name as keyof typeof op.settings]));
      }
    if (pairs.length) edits.push("settings=json_set(settings," + pairs.join(",") + ")");
  }
  if ((op.kind === "settings" || op.kind === "menus") && op.menus) {
    const locations = op.kind === "menus" && op.locations ? op.locations : (Object.keys(op.menus) as ("header" | "footer")[]);
    if (locations.length) {
      edits.push("menus=json_set(menus," + locations.map(() => "?,json(?)").join(",") + ")");
      for (const loc of locations) values.push("$." + loc, JSON.stringify(op.menus[loc]));
    }
  }
  // Comments and media edits can share a queue job. Their operation still
  // has its own sequence and must invalidate the previous anonymous HTML.
  const source = sharedKey ? "(SELECT seq op_seq,idempotency_key id FROM site_ops)" : "publish_jobs";
  const statements = [
    db
      .prepare(
        `UPDATE reader_head SET revision=?,changed=?,seq=j.op_seq${edits.map((e) => "," + e).join("")}
    FROM ${source} j WHERE reader_head.id=1 AND j.id=? AND renderer=? AND j.op_seq>reader_head.seq
      AND j.op_seq < ${HELD_FROM_SQL} AND NOT EXISTS
      (SELECT 1 FROM site_ops WHERE seq>reader_head.seq AND seq<j.op_seq AND kind NOT IN ('schedule','cancel_schedule'))`,
      )
      .bind(job, now, ...values, sharedKey ?? job, RENDERER_REVISION),
  ];
  if (op.kind === "unpublish") {
    // A withdrawal must also invalidate cached pages when a hold or an older
    // job prevents advancing seq. Leave the sequence gap for the publisher.
    statements.push(db.prepare(`UPDATE reader_head SET revision=?,changed=? WHERE id=1 AND
      EXISTS (SELECT 1 FROM publish_jobs WHERE id=? AND op_seq>reader_head.seq)`).bind(job, now, job));
  }
  if (op.kind === "redirect") {
    if (op.to === null) statements.push(db.prepare(`DELETE FROM reader_links WHERE slot=${active} AND path=? AND ${accepted}`).bind(op.from, job));
    else statements.push(db.prepare(`INSERT OR REPLACE INTO reader_links SELECT ${active},?,? WHERE ${accepted}`).bind(op.from, op.to, job));
  }
  if (op.kind === "drop_redirect")
    statements.push(db.prepare(`DELETE FROM reader_redirects WHERE slot=${active} AND path=? AND ${accepted}`).bind(op.from, job));
  if ((op.kind === "publish" || op.kind === "due_publish") && copy) {
    statements.push(
      db
        .prepare(
          `INSERT INTO reader_redirects SELECT slot,path,entry FROM reader_entries
      WHERE slot=${active} AND entry=? AND path<>? AND ${accepted}
      ON CONFLICT(slot,path) DO UPDATE SET entry=excluded.entry`,
        )
        .bind(copy.entryId, copy.path, job),
    );
    statements.push(db.prepare(`DELETE FROM reader_redirects WHERE slot=${active} AND path=? AND ${accepted}`).bind(copy.path, job));
  }
  if (op.kind === "publish" || op.kind === "due_publish" || op.kind === "unpublish") {
    statements.push(db.prepare(`DELETE FROM reader_entries WHERE slot=${active} AND entry=? AND ${accepted}`).bind(op.entryId, job));
    if ((op.kind === "publish" || op.kind === "due_publish") && copy) {
      const rows = rowsFor([{ ...copy, publicationId: op.publicationId }], new Map(Object.entries(heldTagSlugs ?? {})));
      statements.push(insertRows(db, rows, active, accepted, job));
    }
    const flags = providers("reader_head.slot");
    statements.push(db.prepare(`UPDATE reader_head SET videos=${flags},video_date=? WHERE revision=? AND videos<>${flags}`).bind(now, job));
  }
  return statements;
}

export async function visible(db: D1Database, job: string | null) {
  if (!job) return false;
  return !!(await db.prepare("SELECT 1 FROM reader_head h JOIN publish_jobs j ON j.id=? WHERE h.id=1 AND h.seq>=j.op_seq").bind(job).first());
}

interface Stage {
  slot: string;
  seq: number;
  cursor: string;
}
export interface Ready {
  slot: string;
  seq: number;
  settings: string;
  menus: string;
  admin: string;
  origin: string;
}

// Populate a private slot using a durable keyset cursor. A restart repeats at
// most one batch. A changed source sequence invalidates the entire candidate.
export async function stageReader(env: Env, seq: number, over: () => boolean): Promise<Ready | null | undefined> {
  const db = env.DB;
  const head = await readerHead(db);
  if (head && head.renderer === RENDERER_REVISION && head.seq >= seq) return;
  let stage = await db.prepare("SELECT * FROM reader_stage WHERE id=1").first<Stage>();
  if (stage?.seq !== seq) {
    stage = { slot: randomId(), seq, cursor: "entry:" };
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO reader_retired SELECT slot FROM reader_stage"),
      db.prepare("INSERT OR REPLACE INTO reader_stage VALUES(1,?,?,?)").bind(stage.slot, seq, stage.cursor),
    ]);
  }
  const { slot } = stage;
  let cursor = stage.cursor;
  // Project order lives outside a publication. Resolve tag slugs per batch. Migration never needs comments, media or HTML.
  const input = await readInput(env, null, null, []);
  if (input.appliedSeq !== seq) throw Error("Publication changed during reader migration");
  let batches = 0;
  // Tag holders are immutable. Reuse resolved paths within this slice only.
  const paths = new Map<string, string>();
  do {
    // Bound the payload before returning it to the Worker. Only identifiers
    // and sizes enter the SQL window, so a single large post travels alone.
    const { results } = await db
      .prepare(
        `WITH batch AS (
        SELECT s.key,p.id,length(CAST(p.data_json AS BLOB)) n FROM published_state s
        JOIN entry_publications p ON p.id=json_extract(s.value_json,'$')
        WHERE s.key>? AND s.key<'entry;' ORDER BY s.key LIMIT 64
      ), sized AS (SELECT key,id,sum(n) OVER (ORDER BY key) bytes,row_number() OVER (ORDER BY key) pos FROM batch)
      SELECT b.key,p.id,p.data_json,e.created_by,${PROJECT_POSITION} FROM sized b JOIN entry_publications p ON p.id=b.id
      LEFT JOIN entries e ON e.id=p.entry_id WHERE b.pos=1 OR b.bytes<=${MEMORY.conversionBatch} ORDER BY b.key`,
      )
      .bind(cursor)
      .all<{ key: string; id: string; data_json: string; position: number | null; created_by: string }>();
    if (!results.length) {
      await db
        .prepare(
          `INSERT OR REPLACE INTO reader_redirects SELECT ?,substr(key,10),json_extract(value_json,'$')
        FROM published_state WHERE key>='redirect:' AND key<'redirect;'`,
        )
        .bind(slot)
        .run();
      await db
        .prepare(
          `INSERT OR REPLACE INTO reader_links SELECT ?,substr(key,17),json_extract(value_json,'$')
        FROM published_state WHERE key>='custom_redirect:' AND key<'custom_redirect;'`,
        )
        .bind(slot)
        .run();
      return { slot, seq, settings: JSON.stringify(input.settings), menus: JSON.stringify(input.menus), admin: input.adminPath, origin: input.origin };
    }
    const next = results.at(-1)!.key;
    const unresolved = new Set<string>();
    const copies: Copy[] = [];
    for (const { id, data_json: data, created_by: createdBy, position } of results) {
      const copy = JSON.parse(data) as Copy;
      copy.author_id ??= createdBy;
      copy.menu_order = position ?? copy.menu_order;
      copy.publicationId = id;
      copies.push(copy);
      for (const name of copy.tags) if (!paths.has(name)) unresolved.add(name);
    }
    results.length = 0;
    const holders = await slugHolders(db, "tag", [...unresolved]);
    const rows = rowsFor(copies, holders, paths);
    copies.length = 0;
    if (paths.size > 512) paths.clear();
    const [saved] = await db.batch([
      insertRows(
        db,
        rows,
        "(SELECT slot FROM reader_stage WHERE id=1)",
        "EXISTS(SELECT 1 FROM reader_stage WHERE id=1 AND slot=? AND cursor=?)",
        slot,
        cursor,
      ),
      db.prepare("UPDATE reader_stage SET cursor=? WHERE slot=? AND cursor=?").bind(next, slot, cursor),
    ]);
    if (!saved?.meta.changes) throw Error("Reader migration lost its cursor");
    cursor = next;
  } while (++batches < 16 && !over());
  return null;
}

export function activateReader(db: D1Database, ready?: Ready) {
  if (!ready) return [];
  return [
    // The private slot may have been built before a withdrawal. Apply any
    // newer removals inside the swap transaction, including held operations.
    db.prepare(`DELETE FROM reader_entries WHERE slot IN
      (SELECT slot FROM reader_stage WHERE slot=? AND seq=?) AND entry IN
      (SELECT entry_id FROM publish_jobs WHERE op_seq>? AND kind='unpublish')`).bind(ready.slot, ready.seq, ready.seq),
    db
      .prepare(
        "INSERT OR IGNORE INTO reader_retired SELECT slot FROM reader_head WHERE seq<=? AND slot<>? AND EXISTS(SELECT 1 FROM reader_stage WHERE slot=?)",
      )
      .bind(ready.seq, ready.slot, ready.slot),
    db
      .prepare(
        `INSERT OR REPLACE INTO reader_head SELECT 1,slot,seq,?,?,?,?,?,?,?,${providers("reader_stage.slot")},
      CASE WHEN (SELECT videos FROM reader_head WHERE id=1) IS ${providers("reader_stage.slot")}
      THEN (SELECT video_date FROM reader_head WHERE id=1) WHEN ${providers("reader_stage.slot")}<>0 OR EXISTS(SELECT 1 FROM reader_head) THEN ? END FROM reader_stage
      WHERE slot=? AND seq=? AND NOT EXISTS (SELECT 1 FROM reader_head WHERE seq>?)`,
      )
      .bind(randomId(), nowIso(), ready.settings, ready.menus, ready.admin, ready.origin, RENDERER_REVISION, nowIso(), ready.slot, ready.seq, ready.seq),
    db.prepare("DELETE FROM reader_stage WHERE slot=?").bind(ready.slot),
  ];
}

export async function retireReaders(db: D1Database) {
  const slot = await db
    .prepare(`SELECT slot FROM reader_retired WHERE slot NOT IN (SELECT slot FROM reader_head UNION ALL SELECT slot FROM reader_stage) LIMIT 1`)
    .first<string>("slot");
  if (!slot) return false;
  const tables = ["reader_entries", "reader_redirects", "reader_links"];
  const results = await db.batch(
    tables.map((table) =>
      db
        .prepare(
          `DELETE FROM ${table} WHERE rowid IN
    (SELECT rowid FROM ${table} WHERE slot=? AND slot NOT IN (SELECT slot FROM reader_head UNION ALL SELECT slot FROM reader_stage) LIMIT 256)`,
        )
        .bind(slot),
    ),
  );
  if (results.some((r) => r.meta.changes >= 256)) return true;
  await db.prepare("DELETE FROM reader_retired WHERE slot=?").bind(slot).run();
  return !!(await db.prepare("SELECT 1 FROM reader_retired LIMIT 1").first());
}
