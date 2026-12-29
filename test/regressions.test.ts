// Regression tests for review findings: orphan clean-up across listing pages, sized-copy media
// references, revision restore of `pinned`, a move to the trash after a concurrent address change,
// Unpublish after Make live, racing settings and menu saves, retained theme files, and the SEO and
// project-page rules of the site renderer.

import { env } from "cloudflare:workers";
import { runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { DAY_MS } from "../src/config";
import type { EntryRow } from "../src/content/entries";
import { moveToTrash } from "../src/content/trash";
import { publishNow } from "../src/content/publish";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import { runCron } from "../src/cron";
import { removeOrphanFiles } from "../src/media/cleanup";
import { forgetPointer } from "../src/publisher/pointer";
import { forgetLists } from "../src/publisher/serve";
import { recordOp } from "../src/publisher/ops";
import { settleEntries } from "../src/publisher/state";
import { menusChange, settingsChange } from "../src/publisher/site-changes";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { MANIFESTS } from "../themes/manifests";
import { addUser, call, signedInAs, publishEntry } from "./helpers";
import { photo, plain, stored } from "./body";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const publisher = () => env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));

async function settle(): Promise<void> {
  for (let round = 0; round < 10; round++) {
    await publisher().wake();
    await runDurableObjectAlarm(publisher());
    const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status IN ('waiting', 'building')").first<{ n: number }>();
    if (!open?.n) break;
  }
  await forgetPointer();
  forgetLists();
}

async function newEntry(cookie: string, type = "post"): Promise<{ id: string; version: number }> {
  const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type }, cookie }));
  const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
  return { id, version: entry.version };
}

async function save(cookie: string, id: string, version: number, body: Record<string, unknown>): Promise<number> {
  const response = await call(`/ctrl/api/entries/${id}`, { method: "PUT", body: { version, ...body }, cookie });
  expect(response.status).toBe(200);
  return (await json<{ version: number }>(response)).version;
}

const currentVersion = async (cookie: string, id: string): Promise<number> => (await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }))).entry.version;

const png = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
};

describe("media clean-up and references", () => {
  it("keeps a sized copy when its listing page ends before its original", async () => {
    const original = "media/library/2026-01/photo-aaaa.png";
    const copy = "media/library/2026-01/photo-aaaa-600.webp";
    const stray = "media/library/2026-01/stray-bbbb.png";
    await env.DB.prepare("INSERT INTO media (id, r2_key, folder, filename, mime, bytes, width, height, alt, sha256, variants_json, uploaded_by, uploaded_at) VALUES (?, ?, 'library/2026-01', 'photo.png', 'image/png', 1, 10, 10, '', '', '[600]', 'u', ?)")
      .bind("cleanup-photo", original, new Date().toISOString())
      .run();
    // A listing whose first page ends on the sized copy and whose second page holds the original.
    const old = new Date(0);
    const pages = [[copy], [original, stray]];
    const deleted: string[] = [];
    const media = {
      list: async ({ cursor }: { cursor?: string }) => {
        const index = cursor ? Number(cursor) : 0;
        return { objects: pages[index]!.map((key) => ({ key, uploaded: old })), truncated: index + 1 < pages.length, cursor: String(index + 1) };
      },
      delete: async (keys: string[]) => void deleted.push(...keys),
      get: async () => null,
      put: async () => undefined,
    };
    const removed = await removeOrphanFiles({ ...env, MEDIA: media as unknown as R2Bucket }, Date.now() + DAY_MS);
    expect(deleted).toEqual([stray]);
    expect(removed).toBe(1);
  });

  it("runs the daily clean-up even when earlier work in the tick fails", async () => {
    const swept: string[] = [];
    // Bindings keep private state, so every method is called on the real object.
    const bound = <T extends object>(target: T, name: string | symbol) => {
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    };
    const db = new Proxy(env.DB, { get: (target, name) => (name === "batch" ? () => Promise.reject(new Error("d1 down")) : bound(target, name)) });
    const media = new Proxy(env.MEDIA, { get: (target, name) => (name === "get" ? (key: string) => (swept.push(key), target.get(key)) : bound(target, name)) });
    const dailyTick = Date.UTC(2026, 0, 2, 3, 1);
    await expect(runCron({ ...env, DB: db, MEDIA: media } as Env, dailyTick)).rejects.toThrow("d1 down");
    expect(swept).toContain("sweep/media-position");
  });

  it("starts the next sweep where the last one stopped, and from the top after the end", async () => {
    // Eleven one-object pages: a run reads ten, so the eleventh waits for the next run.
    const keys = Array.from({ length: 11 }, (_, index) => `media/library/2026-01/sweep-${String(index).padStart(2, "0")}.png`);
    let position = "";
    const deleted: string[] = [];
    const media = {
      list: async ({ cursor, startAfter }: { cursor?: string; startAfter?: string }) => {
        const index = cursor ? Number(cursor) : startAfter ? keys.indexOf(startAfter) + 1 : 0;
        return { objects: [{ key: keys[index]!, uploaded: new Date(0) }], truncated: index + 1 < keys.length, cursor: String(index + 1) };
      },
      delete: async (removedKeys: string[]) => void deleted.push(...removedKeys),
      get: async () => ({ text: async () => position }),
      put: async (_key: string, value: string) => void (position = value),
    };
    const bucket = { ...env, MEDIA: media as unknown as R2Bucket };
    await removeOrphanFiles(bucket, Date.now() + DAY_MS);
    expect(deleted).toEqual(keys.slice(0, 10));
    expect(position).toBe(keys[9]);
    await removeOrphanFiles(bucket, Date.now() + DAY_MS);
    expect(deleted).toEqual(keys);
    expect(position).toBe("");
  });

  it("counts a sized copy in the text as a use of its original", async () => {
    const cookie = await signedInAs("variant-ref@site.example", "editor");
    const { media } = await json<{ media: { id: string; url: string } }>(await call("/ctrl/api/media?filename=photo.png&place=library", { raw: png(1600, 900), cookie }));
    const post = await newEntry(cookie);
    const sized = media.url.replace(/\.png$/, "-600.webp");
    await save(cookie, post.id, post.version, { body_json: stored(photo(sized, "A photo")) });
    const reference = await env.DB.prepare("SELECT 1 FROM media_refs WHERE media_id = ? AND ref_kind = 'working' AND ref_id = ?").bind(media.id, post.id).first();
    expect(reference).not.toBeNull();
    expect((await call(`/ctrl/api/media/${media.id}`, { method: "DELETE", cookie })).status).toBe(409);
  });
});

describe("entries", () => {
  it("restores a revision's pinned post as pinned", async () => {
    const cookie = await signedInAs("restore-pin@site.example", "owner");
    const post = await newEntry(cookie);
    const pinnedVersion = await save(cookie, post.id, post.version, { title: "Pinned", pinned: true });
    const unpinnedVersion = await save(cookie, post.id, pinnedVersion, { title: "Unpinned", pinned: false });
    const { revisions } = await json<{ revisions: { id: string; version: number }[] }>(await call(`/ctrl/api/entries/${post.id}/revisions`, { cookie }));
    const target = revisions.find((revision) => revision.version === pinnedVersion)!;
    expect((await call(`/ctrl/api/entries/${post.id}/revisions/${target.id}/restore`, { body: { version: unpinnedVersion }, cookie })).status).toBe(200);
    const row = await env.DB.prepare("SELECT pinned, title FROM entries WHERE id = ?").bind(post.id).first<{ pinned: number; title: string }>();
    expect(row).toEqual({ pinned: 1, title: "Pinned" });
  });

  it("leaves a draft whose address changed after the moving request read it, and frees the new one on the next try", async () => {
    const cookie = await signedInAs("delete-race@site.example", "editor");
    const post = await newEntry(cookie);
    const first = await save(cookie, post.id, post.version, { slug: "race-first" });
    const stale = (await env.DB.prepare("SELECT * FROM entries WHERE id = ?").bind(post.id).first<EntryRow>())!;
    await save(cookie, post.id, first, { slug: "race-second" });
    const actor = { userId: "delete-race", userName: "Race", ipPrefix: "", userAgent: "" };
    expect(await moveToTrash(env.DB, stale, actor)).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM path_owners WHERE path = '/race-second' AND owner_id = ?").bind(post.id).first()).not.toBeNull();
    const fresh = (await env.DB.prepare("SELECT * FROM entries WHERE id = ?").bind(post.id).first<EntryRow>())!;
    expect(await moveToTrash(env.DB, fresh, actor)).toMatchObject({ status: "draft" });
    expect(await env.DB.prepare("SELECT 1 FROM path_owners WHERE owner_id = ?").bind(post.id).first()).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM path_holds WHERE holder_kind = 'working' AND holder_id = ?").bind(post.id).first()).toBeNull();
  });
});

describe("publishing", () => {
  it("unpublishes an entry that Make live brought back", async () => {
    const cookie = await signedInAs("unpub-restored@example.com", "owner");
    const post = await newEntry(cookie);
    const saved = await save(cookie, post.id, post.version, { title: "Comes back", slug: "comes-back", body_json: plain("Words.") });
    const published = await json<{ version: number }>(await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version: saved } }));
    await settle();
    const withPost = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    expect((await call(`/ctrl/api/entries/${post.id}/unpublish`, { cookie, body: { version: published.version } })).status).toBe(200);
    await settle();
    expect((await call("/comes-back")).status).toBe(404);
    expect((await call(`/ctrl/api/site-versions/${withPost?.id}/make-live`, { cookie, body: {} })).status).toBe(202);
    await settle();
    expect((await call("/comes-back")).status).toBe(200);
    const again = await call(`/ctrl/api/entries/${post.id}/unpublish`, { cookie, body: { version: await currentVersion(cookie, post.id) } });
    expect(again.status).toBe(200);
    // Unpublished is enough, also before the site has taken that in.
    expect((await call(`/ctrl/api/entries/${post.id}`, { method: "DELETE", cookie })).status).toBe(200);
    await settle();
    expect((await call("/comes-back")).status).toBe(404);
  });

  it("sets entries right that an earlier Make live left with another status, and leaves waiting operations alone", async () => {
    const cookie = await signedInAs("make-live-repair@example.com", "owner");
    const made = async (slug: string) => {
      const post = await newEntry(cookie);
      const version = await save(cookie, post.id, post.version, { title: slug, slug, body_json: plain("Words.") });
      expect((await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version } })).status).toBe(200);
      await settle();
      return post.id;
    };
    const [back, off, binned, fine] = [await made("repair-back"), await made("repair-off"), await made("repair-binned"), await made("repair-fine")];
    await env.DB.batch([
      env.DB.prepare("UPDATE entries SET status = 'draft', published_publication_id = NULL WHERE id IN (?, ?)").bind(back, binned),
      env.DB.prepare("UPDATE entries SET deleted_at = '2026-12-27T00:00:00.000Z' WHERE id = ?").bind(binned),
      env.DB.prepare("DELETE FROM published_state WHERE key = ?").bind(`entry:${off}`),
    ]);
    // Published and not taken in yet: the published state does not have it.
    const post = await newEntry(cookie);
    const version = await save(cookie, post.id, post.version, { title: "Waiting", slug: "repair-waiting", body_json: plain("Words.") });
    const entry = (await env.DB.prepare("SELECT * FROM entries WHERE id = ?").bind(post.id).first<EntryRow>())!;
    expect(await publishNow(env.DB, entry, version, { userId: entry.created_by, userName: "Asha", ipPrefix: "", userAgent: "" })).toMatchObject({ ok: true });
    // The migration asks for one build, as nothing else may change the site for months.
    const repair = env.TEST_MIGRATIONS.find((one) => one.name.startsWith("0026"))!;
    await env.DB.batch(repair.queries.map((query) => env.DB.prepare(query)));
    expect(await env.DB.prepare("SELECT kind, status FROM publish_jobs WHERE idempotency_key = 'migration:0026'").first()).toEqual({ kind: "rebuild", status: "waiting" });
    // The first operation is that publish alone: what a waiting operation decides is not touched before it is applied.
    await settleEntries(env.DB);
    const read = async (id: string) => {
      const row = await env.DB.prepare("SELECT e.status, e.published_publication_id IS NOT NULL AS live, EXISTS (SELECT 1 FROM published_state WHERE key = 'entry:' || e.id) AS shown FROM entries e WHERE e.id = ?").bind(id).first<{ status: string; live: number; shown: number }>();
      return [row?.status, row?.live, row?.shown];
    };
    expect(await read(back)).toEqual(["published", 1, 1]);
    expect(await read(off)).toEqual(["draft", 0, 0]);
    expect(await read(binned)).toEqual(["draft", 0, 0]);
    expect(await read(fine)).toEqual(["published", 1, 1]);
    expect(await read(post.id)).toEqual(["published", 1, 0]);
    await settle();
    expect(await read(post.id)).toEqual(["published", 1, 1]);
    expect([(await call("/repair-back")).status, (await call("/repair-off")).status, (await call("/repair-binned")).status]).toEqual([200, 404, 404]);
  });

  it("gives entries their status after a Make live that an earlier version recorded", async () => {
    const cookie = await signedInAs("make-live-older@example.com", "owner");
    const post = await newEntry(cookie);
    const version = await save(cookie, post.id, post.version, { title: "Older", slug: "older-make-live", body_json: plain("Words.") });
    const published = await json<{ version: number }>(await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version } }));
    await settle();
    const withPost = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    expect((await call(`/ctrl/api/entries/${post.id}/unpublish`, { cookie, body: { version: published.version } })).status).toBe(200);
    await settle();
    await env.DB.batch(recordOp(env.DB, { kind: "make_live", siteVersionId: withPost!.id }, `make_live:${withPost!.id}:older`, null).statements);
    await settle();
    expect((await call("/older-make-live")).status).toBe(200);
    const entry = await env.DB.prepare("SELECT status, version FROM entries WHERE id = ?").bind(post.id).first<{ status: string; version: number }>();
    expect(entry?.status).toBe("published");
    expect((await call(`/ctrl/api/entries/${post.id}/unpublish`, { cookie, body: { version: entry!.version } })).status).toBe(200);
    await settle();
    expect((await call("/older-make-live")).status).toBe(404);
  });

  it("takes a page in the bin off again after a run that stopped before it did", async () => {
    const cookie = await signedInAs("settle-again@example.com", "owner");
    const id = await publishEntry(cookie, "page", "settle-again");
    await settle();
    const { version, publication } = (await env.DB.prepare("SELECT version, published_publication_id AS publication FROM entries WHERE id = ?").bind(id).first<{ version: number; publication: string }>())!;
    expect((await call(`/ctrl/api/entries/${id}/unpublish`, { cookie, body: { version } })).status).toBe(200);
    expect((await call(`/ctrl/api/entries/${id}`, { method: "DELETE", cookie })).status).toBe(200);
    await settle();
    // As a Make live leaves it whose run stopped there: every operation is applied, and its job still waits.
    await env.DB.batch([
      env.DB.prepare("INSERT INTO published_state (key, value_json, op_seq) VALUES ('entry:' || ?, ?, 1)").bind(id, JSON.stringify(publication)),
      env.DB.prepare("UPDATE publish_jobs SET status = 'waiting' WHERE op_seq = (SELECT MAX(op_seq) FROM publish_jobs)"),
    ]);
    await settle();
    expect(await env.DB.prepare("SELECT 1 FROM published_state WHERE key = 'entry:' || ?").bind(id).first()).toBeNull();
    expect((await call("/settle-again")).status).toBe(404);
  });

  it("searches for text longer than a LIKE pattern may be, in every list", async () => {
    const cookie = await signedInAs("long-search@example.com", "owner");
    const title = "पहाड़ों में सुबह की लंबी सैर और उसके बाद की चाय";
    const post = await newEntry(cookie);
    await save(cookie, post.id, post.version, { title, slug: "a-long-walk", body_json: plain("Words.") });
    const found = await json<{ entries: { id: string }[] }>(await call(`/ctrl/api/entries?type=post&q=${encodeURIComponent(title)}`, { cookie }));
    expect(found.entries.map((one) => one.id)).toEqual([post.id]);
    // A sign that LIKE reads as "any letter" is only itself.
    expect((await json<{ entries: unknown[] }>(await call("/ctrl/api/entries?type=post&q=a_long_walk", { cookie }))).entries).toEqual([]);
    for (const list of ["entries?type=note&", "comments?", "messages?", "redirects?", "media?"]) expect((await call(`/ctrl/api/${list}q=${encodeURIComponent(title)}`, { cookie })).status, list).toBe(200);
    expect((await call(`/ctrl/api/media?folder=${encodeURIComponent(title)}`, { cookie })).status).toBe(200);
  });

  it("keeps both of two racing saves of different settings groups and menus", async () => {
    const cookie = await signedInAs("settings-race@example.com", "owner");
    const userId = await addUser("settings-race-op@example.com", "owner");
    // One applied settings and menus operation, so the public copies exist before the race.
    expect((await call("/ctrl/api/menus/footer", { method: "PUT", cookie, body: { items: [] } })).status).toBe(200);
    const { settings } = await json<{ settings: typeof DEFAULT_SETTINGS }>(await call("/ctrl/api/settings", { cookie }));
    expect((await call("/ctrl/api/settings/general", { method: "PUT", cookie, body: settings.general })).status).toBe(200);
    await settle();

    // Both operations are built from the same earlier read, as two concurrent requests would be.
    const general = { ...settings.general, title: "Raced title" };
    const seo = { ...settings.seo, searchTitle: "Raced search title" };
    const generalOp = await settingsChange(env.DB, "general", general, userId);
    const seoOp = await settingsChange(env.DB, "seo", seo, userId);
    const headerOp = await menusChange(env.DB, "header", [{ label: "Header link", url: "/blog", children: [] }], userId);
    const footerOp = await menusChange(env.DB, "footer", [{ label: "Footer link", url: "/about", children: [] }], userId);
    await env.DB.batch([...generalOp.statements, ...seoOp.statements, ...headerOp.statements, ...footerOp.statements]);
    await settle();

    const state = async (key: string) => JSON.parse((await env.DB.prepare("SELECT value_json FROM published_state WHERE key = ?").bind(key).first<{ value_json: string }>())!.value_json) as Record<string, any>;
    const published = await state("settings");
    expect(published.settings.general.title).toBe("Raced title");
    expect(published.settings.seo.searchTitle).toBe("Raced search title");
    const menus = await state("menus");
    expect(menus.header[0].label).toBe("Header link");
    expect(menus.footer[0].label).toBe("Footer link");
  });

  it("serves the previous version's theme files after an appearance change", async () => {
    const cookie = await signedInAs("retained-theme@example.com", "owner");
    const post = await newEntry(cookie);
    const saved = await save(cookie, post.id, post.version, { title: "Styled", slug: "styled", body_json: plain("Words.") });
    await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version: saved } });
    await settle();
    const before = await (await call("/styled")).text();
    const stylesheets = [...before.matchAll(/href="(\/_kaku\/site\/[0-9a-f]{20}\.css)"/g)].map((match) => match[1]!);
    expect(stylesheets.length).toBeGreaterThan(0);

    const { appearance } = await json<{ appearance: { theme: keyof typeof MANIFESTS; accent: string } }>(await call("/ctrl/api/appearance", { cookie }));
    const accent = MANIFESTS[appearance.theme].accents.find((candidate) => candidate !== appearance.accent)!;
    expect((await call("/ctrl/api/appearance", { method: "PUT", cookie, body: { ...appearance, accent } })).status).toBe(200);
    await settle();
    const after = await (await call("/styled")).text();
    const dropped = stylesheets.filter((path) => !after.includes(path));
    expect(dropped.length).toBeGreaterThan(0);

    for (const path of dropped) {
      const response = await call(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
      expect(response.headers.get("Cache-Control")).toContain("immutable");
      await response.arrayBuffer();
      // The same name with an extension the stored type does not match is not served.
      expect((await call(path.replace(/\.css$/, ".woff2"))).status).toBe(404);
    }
  });
});

const publication = (overrides: Partial<PublicationData> & Pick<PublicationData, "entryId" | "type" | "path" | "title">): BuildInput["entries"][number] => ({
  publicationId: `pub-${overrides.entryId}`,
  section: null,
  subtitle: "",
  body_json: plain("Text."),
  excerpt: "",
  cover_media_id: null,
  seo_title: "",
  seo_description: "",
  preview_title: "",
  preview_description: "",
  fields_json: "{}",
  pinned: 0,
  menu_order: 0,
  tags: [],
  category: null,
  author: "Owner",
  published_at: "2026-03-01T09:00:00.000Z",
  updated_at: "2026-03-02T09:00:00.000Z",
  ...overrides,
});

function siteInput(seo: Partial<BuildInput["settings"]["seo"]> = {}): BuildInput {
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Example Site", tagline: "Notes" },
      reading: {
        ...DEFAULT_SETTINGS.reading,
        sections: [
          { path: "/blog", name: "Writing", type: "post", layout: "year-list", layoutOptions: {}, perPage: 10, showCovers: true, showExcerpts: true, showDates: true },
          { path: "/work", name: "Projects", type: "project", layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true },
        ],
      },
      seo: { ...DEFAULT_SETTINGS.seo, ...seo },
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "minimal" },
    },
    menus: { header: [], footer: [] },
    entries: [
      publication({ entryId: "p1", type: "post", path: "/a-post", section: "/blog", title: "A post" }),
      publication({ entryId: "pr1", type: "project", path: "/listed-only", title: "Listed only", fields_json: JSON.stringify({ ownPage: false }) }),
      publication({ entryId: "pr2", type: "project", path: "/with-page", title: "With page", fields_json: JSON.stringify({ ownPage: true }) }),
    ],
    media: { share: { id: "share", url: "/media/library/2026-01/share-cccc.png", alt: "Share card", width: 1200, height: 630, variants: [], mime: "image/png" } },
    redirects: [{ from: "/old-listed", entryId: "pr1" }],
  };
}

describe("site renderer", () => {
  it("gives a project with its own page switched off no page, sitemap, llms or redirect entry", async () => {
    const site = await renderSite(siteInput(), async () => null);
    expect(site.files.has("/with-page")).toBe(true);
    expect(site.files.has("/listed-only")).toBe(false);
    expect(String(site.files.get("/sitemap.xml")!.body)).not.toContain("/listed-only");
    expect(String(site.files.get("/llms.txt")!.body)).not.toContain("/listed-only");
    expect(site.redirects.has("/old-listed")).toBe(false);
    expect(String(site.files.get("/work")!.body)).toContain("Listed only");
  });

  it("leaves out llms.txt and llms-full.txt when the switch is off", async () => {
    const site = await renderSite(siteInput({ llmsTxt: false }), async () => null);
    expect(site.files.has("/llms.txt")).toBe(false);
    expect(site.files.has("/llms-full.txt")).toBe(false);
  });

  it("uses the SEO search title, default description and share image", async () => {
    const site = await renderSite(siteInput({ searchTitle: "Example Site: notes on walking", defaultDescription: "Walks and notes.", shareImageMediaId: "share" }), async () => null);
    const home = String(site.files.get("/")!.body);
    expect(home).toContain("<title>Example Site: notes on walking</title>");
    expect(home).toContain('<meta name="description" content="Walks and notes.">');
    expect(home).toContain('content="https://example.com/media/library/2026-01/share-cccc.png"');
    const post = String(site.files.get("/a-post")!.body);
    expect(post).toContain('<meta name="description" content="Walks and notes.">');
    expect(post).toContain('content="https://example.com/media/library/2026-01/share-cccc.png"');
  });
});
