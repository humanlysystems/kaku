// Settings › Export: one zip with every entry as Markdown with front matter, the site's settings and
// menus as JSON, and every media file that is not in the trash (docs/design.md, "Install, open
// source and cost"). Working copies are exported, so drafts come too.
//
// The archive is streamed: entries are read in pages and media straight from R2 into the response,
// so memory stays flat however large the library is.

import { auditFor, requireCapability, requireRecentSignIn, type ApiContext } from "./context";
import { readAllSettings } from "../db/settings";
import { conflict } from "../http/respond";
import type { Router } from "../http/router";
import { ZIP_MAX_BYTES, ZipWriter } from "../export/zip";

const ENTRY_PAGE = 100;
/** Room for the Markdown files and JSON on top of the media bytes the database reports. */
const TEXT_ALLOWANCE_BYTES = 256 * 1024 * 1024;
/** Plain ZIP counts files in 16 bits. */
const MAX_FILES = 65_000;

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
  body_md: string;
  fields_json: string;
  seo_title: string;
  seo_description: string;
  cover_key: string | null;
  published_at: string | null;
  scheduled_for: string | null;
  created_at: string;
  updated_at: string;
  labels_json: string;
}

/** A YAML scalar that every YAML parser reads back as the same string. */
const yamlString = (value: string): string => JSON.stringify(value);

function frontMatter(entry: ExportEntry): string {
  const labels = JSON.parse(entry.labels_json) as { kind: string; name: string }[];
  const tags = labels.filter((label) => label.kind === "tag" && label.name).map((label) => label.name);
  const category = labels.find((label) => label.kind === "category")?.name;
  const lines: [string, string | null][] = [
    ["title", yamlString(entry.title)],
    ["subtitle", entry.subtitle ? yamlString(entry.subtitle) : null],
    ["type", entry.type],
    ["status", entry.status],
    ["path", yamlString(entry.public_path)],
    ["section", entry.section ? yamlString(entry.section) : null],
    ["date", entry.published_at ?? entry.scheduled_for],
    ["created", entry.created_at],
    ["updated", entry.updated_at],
    ["excerpt", entry.excerpt ? yamlString(entry.excerpt) : null],
    ["category", category ? yamlString(category) : null],
    ["tags", tags.length > 0 ? `[${tags.map(yamlString).join(", ")}]` : null],
    ["cover", entry.cover_key ? yamlString(`/${entry.cover_key}`) : null],
    ["seo_title", entry.seo_title ? yamlString(entry.seo_title) : null],
    ["seo_description", entry.seo_description ? yamlString(entry.seo_description) : null],
    ["fields", entry.fields_json !== "{}" ? entry.fields_json : null],
  ];
  return `---\n${lines.filter(([, value]) => value !== null).map(([key, value]) => `${key}: ${value}`).join("\n")}\n---\n\n`;
}

/** posts/<slug>.md, pages/<slug>.md or projects/<slug>.md. */
const entryFileName = (entry: ExportEntry): string => `entries/${entry.type}s/${entry.slug}.md`;

async function writeEntries(env: Env, zip: ZipWriter): Promise<void> {
  const encoder = new TextEncoder();
  let after = "";
  for (;;) {
    const { results } = await env.DB.prepare(
      `SELECT e.id, e.type, e.status, e.slug, e.public_path, e.section, e.title, e.subtitle, e.excerpt, e.body_md, e.fields_json, e.seo_title, e.seo_description,
              m.r2_key AS cover_key, e.published_at, e.scheduled_for, e.created_at, e.updated_at,
              COALESCE((SELECT json_group_array(json_object('kind', t.kind, 'name', t.name)) FROM entry_terms et JOIN terms t ON t.id = et.term_id WHERE et.entry_id = e.id), '[]') AS labels_json
       FROM entries e LEFT JOIN media m ON m.id = e.cover_media_id
       WHERE e.deleted_at IS NULL AND e.id > ? ORDER BY e.id LIMIT ?`,
    )
      .bind(after, ENTRY_PAGE)
      .all<ExportEntry>();
    for (const entry of results) await zip.add(entryFileName(entry), encoder.encode(`${frontMatter(entry)}${entry.body_md}\n`), new Date(entry.updated_at));
    if (results.length < ENTRY_PAGE) return;
    after = results[results.length - 1]!.id;
  }
}

async function writeMedia(env: Env, zip: ZipWriter): Promise<void> {
  let after = "";
  for (;;) {
    const { results } = await env.DB.prepare("SELECT r2_key, uploaded_at FROM media WHERE trashed_at IS NULL AND r2_key > ? ORDER BY r2_key LIMIT ?").bind(after, ENTRY_PAGE).all<{ r2_key: string; uploaded_at: string }>();
    for (const row of results) {
      const object = await env.MEDIA.get(row.r2_key);
      // A file missing from R2 is skipped rather than failing the whole export.
      if (object) await zip.add(row.r2_key, object.body, new Date(row.uploaded_at));
    }
    if (results.length < ENTRY_PAGE) return;
    after = results[results.length - 1]!.r2_key;
  }
}

async function writeArchive(env: Env, writer: WritableStreamDefaultWriter<Uint8Array>): Promise<void> {
  const zip = new ZipWriter(writer);
  try {
    const encoder = new TextEncoder();
    await zip.add("settings.json", encoder.encode(`${JSON.stringify(await readAllSettings(env.DB), null, 2)}\n`));
    const { results: menus } = await env.DB.prepare("SELECT * FROM menus").all();
    await zip.add("menus.json", encoder.encode(`${JSON.stringify(menus, null, 2)}\n`));
    await writeEntries(env, zip);
    await writeMedia(env, zip);
    await zip.finish();
  } catch (error) {
    // The download is already under way, so the only signal left is a broken archive; log why.
    console.error(JSON.stringify({ event: "export_failed", message: error instanceof Error ? error.message : String(error) }));
    await writer.abort(error);
  }
}

async function exportSite(context: ApiContext): Promise<Response> {
  requireCapability(context, "export");
  requireRecentSignIn(context);
  const { env } = context;
  const totals = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM entries WHERE deleted_at IS NULL) + (SELECT COUNT(*) FROM media WHERE trashed_at IS NULL) AS files, (SELECT COALESCE(SUM(bytes), 0) FROM media WHERE trashed_at IS NULL) AS bytes").first<{ files: number; bytes: number }>();
  if (Number(totals?.bytes ?? 0) + TEXT_ALLOWANCE_BYTES > ZIP_MAX_BYTES || Number(totals?.files ?? 0) > MAX_FILES) {
    // Deferred: ZIP64 for exports over 4 GB or 65,000 files is not built; such a site copies its media with `wrangler r2 object get`.
    throw conflict("This site is too large for one export file. Its media can be copied from R2 with Wrangler.");
  }
  await auditFor(context, { action: "site_exported", outcome: "done" }).run();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  context.ctx.waitUntil(writeArchive(env, writable.getWriter()));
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
}
