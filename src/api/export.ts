// Tools › Export: one zip with every entry as an HTML file, its comments, the site's settings and menus as JSON, and every
// media file that is not in the trash (docs/design.md, "Install, open source and cost"). Working copies are exported, so
// drafts come too.
//
// The archive is streamed: entries are read in pages and media straight from R2 into the response,
// so memory stays flat however large the library is. An archive past 4 GB or 65,535 files is written
// as ZIP64 (src/export/zip.ts), so no site is too large for one export.

import { neverSavedSql } from "../content/entries";
import { SESSION } from "../config";
import { auditFor, requireCapability, requireRecentSignIn, requireStillSignedIn, type ApiContext } from "./context";
import { readAllSettings } from "../db/settings";
import { json } from "../http/respond";
import type { Router } from "../http/router";
import { ZipWriter } from "../export/zip";
import { html, raw } from "../lib/html";
import { renderStoredBody } from "../render/body";

const ENTRY_PAGE = 100;
/** How often a long download looks whether its owner is still signed in. */
const CHECK_ALLOWED_EVERY_MS = 5_000;
/** Throws once the person may no longer have the export. */
type CheckAllowed = () => Promise<void>;
/** In the archive only when a media file could not be read, so nobody takes the export for complete. */
const MISSING_FILES_NAME = "missing-files.txt";

interface ExportEntry {
  id: string;
  type: string;
  status: string;
  slug: string;
  public_path: string;
  section: string | null;
  title: string;
  subtitle: string;
  excerpt: string;
  body_json: string;
  fields_json: string;
  seo_title: string;
  seo_description: string;
  preview_title: string;
  preview_description: string;
  pinned: number;
  author: string | null;
  cover_key: string | null;
  published_at: string | null;
  scheduled_for: string | null;
  created_at: string;
  updated_at: string;
  labels_json: string;
  has_comments: number;
}

interface ExportComment {
  id: string;
  /** The comment this one answers, or null. */
  replyTo: string | null;
  name: string;
  email: string | null;
  text: string;
  /** waiting, approved, spam or deleted. A deleted comment keeps its place for the replies to it, without its name and text. */
  status: string;
  createdAt: string;
}

/** The export's files sit two folders down, so an address in Media becomes a path to the copy in the archive. */
const toArchivePath = (body: string): string => body.replace(/ (src|href)="\/media\//g, ' $1="../../media/');

/** One entry as a page that opens in any browser. What the page does not show is in its meta tags. */
function entryPage(entry: ExportEntry): string {
  const labels = JSON.parse(entry.labels_json) as { kind: string; name: string }[];
  const details: [string, string | null | undefined][] = [
    ["subtitle", entry.subtitle],
    ["type", entry.type],
    ["status", entry.status],
    ["path", entry.public_path],
    ["section", entry.section],
    ["date", entry.published_at ?? entry.scheduled_for],
    ["created", entry.created_at],
    ["updated", entry.updated_at],
    ["excerpt", entry.excerpt],
    ["category", labels.find((label) => label.kind === "category")?.name],
    ...labels.filter((label) => label.kind === "tag").map((label): [string, string] => ["tag", label.name]),
    ["cover", entry.cover_key ? `../../${entry.cover_key}` : null],
    ["seo_title", entry.seo_title],
    ["seo_description", entry.seo_description],
    ["sharing_title", entry.preview_title],
    ["sharing_description", entry.preview_description],
    ["author", entry.author],
    ["pinned", entry.pinned ? "yes" : null],
    ["fields", entry.fields_json === "{}" ? null : entry.fields_json],
  ];
  const body = raw(toArchivePath(renderStoredBody(entry.body_json, () => null).html.value));
  return `${html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>${entry.title}</title>
${details.filter(([, value]) => value).map(([name, value]) => html`<meta name="${name}" content="${value}">\n`)}</head>
<body>
<h1>${entry.title}</h1>
${entry.subtitle ? html`<p>${entry.subtitle}</p>\n` : ""}${body}</body>
</html>`}\n`;
}

/** posts/<slug>, pages/<slug>, projects/<slug> or notes/<slug>, the same for an entry and its comments. */
const entryName = (entry: ExportEntry): string => `${entry.type}s/${entry.slug}`;

/** The hashes that protect against spam stay behind: they mean nothing outside this site. */
const COMMENTS_SQL = `SELECT id, parent_id AS replyTo, CASE status WHEN 'deleted' THEN '' ELSE name END AS name,
         CASE status WHEN 'deleted' THEN NULL ELSE email END AS email, CASE status WHEN 'deleted' THEN '' ELSE body END AS text,
         status, created_at AS createdAt
  FROM comments WHERE entry_id = ? AND (created_at,id) > (?,?) ORDER BY created_at, id LIMIT 48`;

async function writeComments(env: Env, zip: ZipWriter, entry: ExportEntry): Promise<void> {
  const { type, title, public_path: path } = entry;
  const encoder = new TextEncoder();
  let date = "", id = "";
  await zip.add(`comments/${entryName(entry)}.json`,new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(encoder.encode('{"entry":'+JSON.stringify({type,title,path})+',"comments":[')); },
    async pull(controller) {
      const rows = await env.DB.prepare(COMMENTS_SQL).bind(entry.id,date,id).all<ExportComment>();
      if (rows.results.length) {
        controller.enqueue(encoder.encode((id ? "," : "")+JSON.stringify(rows.results).slice(1,-1)));
        const last = rows.results.at(-1)!;
        date = last.createdAt;
        id = last.id;
      }
      if (rows.results.length < 48) {
        controller.enqueue(encoder.encode("]}\n"));
        controller.close();
      }
    },
  }));
}

async function writeEntries(env: Env, zip: ZipWriter, checkAllowed: CheckAllowed): Promise<void> {
  const encoder = new TextEncoder();
  let after = "";
  for (;;) {
    const { results } = await env.DB.prepare(
      `WITH candidates AS (SELECT e.id,length(CAST(e.body_json AS BLOB))+length(CAST(e.fields_json AS BLOB)) size
          FROM entries e WHERE e.deleted_at IS NULL AND NOT ${neverSavedSql("e")} AND e.id > ? ORDER BY e.id LIMIT ?),
        sized AS (SELECT id,row_number() OVER (ORDER BY id) n,sum(size) OVER (ORDER BY id) bytes FROM candidates)
       SELECT e.id, e.type, e.status, e.slug, e.public_path, e.section, e.title, e.subtitle, e.excerpt, e.body_json, e.fields_json, e.seo_title, e.seo_description, e.preview_title, e.preview_description, e.pinned,
              (SELECT name FROM users WHERE id = e.created_by) AS author, m.r2_key AS cover_key, e.published_at, e.scheduled_for, e.created_at, e.updated_at,
              COALESCE((SELECT json_group_array(json_object('kind', t.kind, 'name', t.name)) FROM entry_terms et JOIN terms t ON t.id = et.term_id WHERE et.entry_id = e.id), '[]') AS labels_json,
              EXISTS (SELECT 1 FROM comments c WHERE c.entry_id = e.id) AS has_comments
       FROM entries e LEFT JOIN media m ON m.id = e.cover_media_id
       WHERE e.id IN (SELECT id FROM sized WHERE n=1 OR bytes<=262144) ORDER BY e.id`,
    )
      .bind(after, ENTRY_PAGE)
      .all<ExportEntry>();
    await checkAllowed();
    for (const entry of results) {
      await zip.add(`entries/${entryName(entry)}.html`, encoder.encode(entryPage(entry)), new Date(entry.updated_at));
      if (entry.has_comments) await writeComments(env, zip, entry);
    }
    if (!results.length) return;
    after = results[results.length - 1]!.id;
  }
}

/** Writes the media files and returns the names of those missing from R2, which must not fail the whole export. */
async function writeMedia(env: Env, zip: ZipWriter, checkAllowed: CheckAllowed): Promise<string[]> {
  let checkedAt = Date.now();
  const missing: string[] = [];
  let after = "";
  for (;;) {
    const { results } = await env.DB.prepare("SELECT r2_key, uploaded_at, bytes FROM media WHERE trashed_at IS NULL AND r2_key > ? ORDER BY r2_key LIMIT ?").bind(after, ENTRY_PAGE).all<{ r2_key: string; uploaded_at: string; bytes: number }>();
    for (const row of results) {
      if (Date.now() - checkedAt >= CHECK_ALLOWED_EVERY_MS) {
        await checkAllowed();
        checkedAt = Date.now();
      }
      const object = await env.MEDIA.get(row.r2_key);
      // R2's own size is used when it differs from the row, since it is what the stream delivers.
      if (!object) missing.push(row.r2_key);
      else await zip.add(row.r2_key, object.body, new Date(row.uploaded_at), Math.max(object.size, row.bytes));
    }
    if (results.length < ENTRY_PAGE) return missing;
    after = results[results.length - 1]!.r2_key;
  }
}

/**
 * Streams the archive into `writer`. When it stops before the end (a failed read, the owner signed out, or the download
 * cancelled so a write rejects), the download is already under way and the only signal left is a
 * broken archive, so the log records the stage reached and how much was written.
 */
export async function writeArchive(env: Env, writer: WritableStreamDefaultWriter<Uint8Array>, checkAllowed: CheckAllowed): Promise<void> {
  const download = crypto.randomUUID();
  let spilled = false;
  const zip = new ZipWriter(writer, 0, {
    async put(part, bytes) {
      spilled = true;
      await env.DB.prepare("INSERT INTO export_directory(download,part,header) VALUES(?,?,?)").bind(download,part,bytes).run();
    },
    async get(part) {
      await checkAllowed();
      const row = await env.DB.prepare("SELECT header FROM export_directory WHERE download=? AND part=?").bind(download,part).first<{header:number[] | ArrayBuffer}>();
      if (!row) throw Error("Missing export directory block");
      return new Uint8Array(row.header);
    },
  });
  // Every write reports the end of the stream already.
  writer.closed.catch(() => undefined);
  let stage = "settings";
  try {
    const encoder = new TextEncoder();
    await zip.add("settings.json", encoder.encode(`${JSON.stringify(await readAllSettings(env.DB), null, 2)}\n`));
    stage = "menus";
    const { results: menus } = await env.DB.prepare("SELECT * FROM menus").all();
    await zip.add("menus.json", encoder.encode(`${JSON.stringify(menus, null, 2)}\n`));
    stage = "entries";
    await writeEntries(env, zip, checkAllowed);
    stage = "media";
    const missing = await writeMedia(env, zip, checkAllowed);
    if (missing.length > 0) await zip.add(MISSING_FILES_NAME, encoder.encode(`These files are in the media library but were not in storage, so they are not in this export:\n\n${missing.map((name) => `${name}\n`).join("")}`));
    stage = "directory";
    await zip.finish();
  } catch (error) {
    console.error(
      JSON.stringify({ event: "export_cut_short", stage, files: zip.filesWritten, bytes: zip.bytesWritten, message: error instanceof Error ? error.message : String(error) }),
    );
    // A cancelled download has already errored the stream, so aborting it again can throw too.
    await writer.abort(error).catch(() => undefined);
  } finally {
    if (spilled) await env.DB.prepare("DELETE FROM export_directory WHERE download=?").bind(download).run();
  }
}

function requireExport(context: ApiContext): void {
  requireCapability(context, "export");
  requireRecentSignIn(context);
}

/** Asked before the browser follows the link to the zip: a refusal can be shown on the page then, and never lands in the downloads. */
function mayExport(context: ApiContext): Response {
  requireExport(context);
  return json({ ok: true });
}

/** A download goes on after its page is closed. On a shared computer the rest of the site must not arrive once its owner has signed out. */
const stillAllowed = (context: ApiContext): CheckAllowed => async () => {
  // Marked as background, so a long download does not keep an idle session open.
  const request = new Request(context.request.url, { headers: { Cookie: context.request.headers.get("Cookie") ?? "", [SESSION.backgroundHeader]: "1" } });
  const now = { ...context, request };
  await requireStillSignedIn(now);
  requireCapability(now, "export");
};

async function exportSite(context: ApiContext): Promise<Response> {
  requireExport(context);
  const { env } = context;
  await auditFor(context, { action: "site_exported", outcome: "done" }).run();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  context.ctx.waitUntil(writeArchive(env, writable.getWriter(), stillAllowed(context)));
  const day = new Date().toISOString().slice(0, 10);
  return new Response(readable, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="kaku-export-${day}.zip"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function exportRoutes(router: Router<ApiContext>): void {
  router.get("/export", exportSite);
  router.get("/export/check", mayExport);
}
