import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, expect, it, vi } from "vitest";
import { AUTOSAVE_DELAY_MS, RATE_LIMITS } from "../src/config";
import { servePreview, servePreviewStylesheet, serveThemePreview } from "../src/admin/preview";
import { previews } from "../src/lib/render-capacity";
import { reserveLimit } from "../src/limiter";
import { holdPublishingStatement, RELEASE_HOLD_SQL } from "../src/publisher/holds";
import { activateReader, readerHead } from "../src/publisher/reader-index";
import { serveReader } from "../src/publisher/reader";
import { plain } from "./body";
import { call, holdPublisher, publishEntry, settleSite, signedInAs } from "./helpers";

let cookie: string;
beforeAll(async () => {
  cookie = await signedInAs("publisher-checks@example.com", "owner");
});
const text = async (path: string) => (await call(path)).text();
const versionOf = async (endpoint: string) => ((await (await call(endpoint, { cookie })).json()) as { entry: { version: number } }).entry.version;

it("selects active home projects before limiting and follows the owner's project order", async () => {
  const section = {
    path: "/work",
    name: "Work",
    description: "",
    type: "project",
    layout: "list",
    layoutOptions: {},
    perPage: null,
    showCovers: true,
    showExcerpts: true,
    showDates: true,
  };
  const { settings } = await (await call("/ctrl/api/settings", { cookie })).json<{ settings: { reading: { sections: unknown[] } } }>();
  const saved = await call("/ctrl/api/settings/reading", {
    method: "PUT",
    cookie,
    body: { sections: [...settings.reading.sections, section], home: [{ kind: "projects", section: "/work", count: 3 }], homeShows: { kind: "mix" } },
  });
  expect(saved.status).toBe(200);
  const ids: string[] = [];
  for (let i = 1; i <= 25; i++) {
    const status = i <= 22 ? "archived" : "active";
    const slug = status + "-" + i;
    ids.push(await publishEntry(cookie, "project", slug, { fields: { line: slug, group: "", status, ownPage: true, iconMediaId: null, links: [] } }));
  }
  await settleSite();
  const home = await text("/");
  for (const i of [23, 24, 25]) expect(home).toContain("active-" + i);
  expect(home).not.toContain("archived-22");
  const { entries } = await (await call("/ctrl/api/entries?type=project&perPage=100", { cookie })).json<{ entries: { id: string }[] }>();
  const was = entries.map((e) => e.id);
  ids.splice(10, 0, ids.splice(22, 1)[0]!);
  expect((await call("/ctrl/api/entries/order", { method: "PUT", cookie, body: { ids, was } })).status).toBe(200);
  await settleSite();
  const project = await text("/active-23");
  expect(project).toContain('class="post-nav-previous" href="/archived-10"');
  expect(project).toContain('class="post-nav-next" href="/archived-11"');
  const lines = (await text("/llms.txt")).split("\n");
  expect(lines.filter((l) => l === "Projects:")).toHaveLength(1);
}, 60000);

it("follows a moved menu link even on unrelated articles", async () => {
  const id = await publishEntry(cookie, "page", "old-page");
  await publishEntry(cookie, "post", "unrelated");
  expect(
    (await call("/ctrl/api/menus/header", { method: "PUT", cookie, body: { items: [{ label: "Destination", url: "/old-page" }] } })).status,
  ).toBe(200);
  await settleSite();
  const endpoint = "/ctrl/api/entries/" + id;
  const saved = await call(endpoint, {
    cookie,
    method: "PUT",
    body: { version: await versionOf(endpoint), title: "Destination", body_json: plain("Moved"), slug: "new-page" },
  });
  expect(saved.status).toBe(200);
  expect((await call(endpoint + "/publish", { cookie, body: { version: (await saved.json<{ version: number }>()).version } })).status).toBe(200);
  await settleSite();
  const page = await text("/unrelated");
  expect(page).toContain('href="/new-page"');
  expect(page).not.toContain('href="/old-page"');
  expect((await call("/old-page")).status).toBe(301);
});

it("keeps the two-second revision cadence for posts and pages", async () => {
  const editor = await import("#admin/components/editor-autosave");
  expect(editor.AUTOSAVE_DELAY_MS).toBe(AUTOSAVE_DELAY_MS);
  expect(AUTOSAVE_DELAY_MS).toBe(2000);
});

it.each(["reading", "import"])("withdraws before a pending %s job completes and stays withdrawn across swaps", async (kind) => {
  const slug = "withdrawal-" + kind;
  const id = await publishEntry(cookie, "post", slug);
  await settleSite();
  const head = (await readerHead(env.DB))!;
  const endpoint = "/ctrl/api/entries/" + id;
  expect((await call("/" + slug)).status).toBe(200);
  const release = await holdPublisher();
  try {
    if (kind === "reading") {
      const settings = await call("/ctrl/api/settings/reading", { cookie, method: "PUT", body: { postsPerPage: 13 } });
      expect(settings.status).toBe(200);
      const changed = (await readerHead(env.DB))!;
      expect(changed.slot).toBe(head.slot);
      expect(JSON.parse(changed.settings).reading.postsPerPage).toBe(13);
    } else {
      const start = new Date(Date.now() - 61 * 60000).toISOString();
      await env.DB.prepare(
        "INSERT INTO imports (id,source,file_name,file_bytes,status,found_json,step,created_by,created_at,updated_at) SELECT 'run','wordpress','test.xml',1,'running','{}','publish',id,?,? FROM users LIMIT 1",
      )
        .bind(start, new Date().toISOString())
        .run();
      await holdPublishingStatement(env.DB, "run").run();
      await env.DB.prepare("UPDATE publish_holds SET created_at=? WHERE import_id='run'").bind(start).run();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO reader_stage VALUES(1,'staged',?,'entry:')").bind(head.seq),
        env.DB.prepare(
          "INSERT INTO reader_entries SELECT NULL,'staged',entry,publication,path,kind,section,dated,modified,pinned,standalone,youtube,vimeo,memberships,search,cover FROM reader_entries WHERE slot=?",
        ).bind(head.slot),
      ]);
    }
    const answer = await call(endpoint + "/unpublish", { cookie, body: { version: await versionOf(endpoint) } });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ live: true });
    expect((await call("/" + slug)).status).toBe(404);
    for (const path of ["/", "/feed.xml", "/sitemap.xml", "/llms.txt", "/search-index.json"]) expect(await text(path)).not.toContain("/" + slug);
    if (kind === "import") {
      expect((await readerHead(env.DB))!.seq).toBe(head.seq);
      await env.DB.batch(activateReader(env.DB, { ...head, slot: "staged" }));
      expect((await readerHead(env.DB))!.slot).toBe("staged");
      expect((await call("/" + slug)).status).toBe(404);
      await env.DB.batch([
        env.DB.prepare("UPDATE imports SET status='done',step='finished' WHERE id='run'"),
        env.DB.prepare(RELEASE_HOLD_SQL).bind("run", "run"),
      ]);
    }
  } finally {
    await release();
  }
  await settleSite();
  expect((await call("/" + slug)).status).toBe(404);
});

it("checks sign-in before reserving preview capacity", async () => {
  const spy = vi.spyOn(previews, "run");
  try {
    const req = new Request(env.SITE_ORIGIN + "/ctrl/preview/0123456789abcdef");
    expect((await servePreview(req, env, "/ctrl", "0123456789abcdef")).status).toBe(401);
    expect((await serveThemePreview(req, env, "/ctrl", { theme: "minimal", sitePath: "/" })).status).toBe(401);
    expect((await servePreviewStylesheet(req, env, "/ctrl", "/style.css", null)).status).toBe(401);
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

async function direct(path: string, ip = "192.0.2.1") {
  const head = (await readerHead(env.DB))!;
  const ctx = createExecutionContext();
  const req = new Request(head.origin + path, { headers: { "CF-Connecting-IP": ip } });
  const response = await serveReader(req, env, ctx, new URL(req.url).pathname, head);
  await waitOnExecutionContext(ctx);
  return response;
}

it("reuses cached pages and misses with tracking queries, rate limits cold work and invalidates on publish", async () => {
  await publishEntry(cookie, "post", "cached");
  await settleSite();
  expect((await direct("/cached")).status).toBe(200);
  expect((await direct("/missing")).status).toBe(404);
  expect((await direct("/llms.txt")).status).toBe(200);
  const ip = "192.0.2.8";
  for (const name of ["publicRender", "publicExport"] as const)
    expect((await reserveLimit(env, name, { ip }, RATE_LIMITS[name].limit)).allowed).toBe(true);
  expect((await direct("/cached?utm_source=reader", ip)).status).toBe(200);
  expect((await direct("/missing?a=1", ip)).status).toBe(404);
  expect((await direct("/other", ip)).status).toBe(429);
  expect((await direct("/llms.txt?utm_source=reader&comments=2&tags=3", ip)).status).toBe(200);
  expect((await direct("/llms-full.txt", ip)).status).toBe(429);
  await publishEntry(cookie, "post", "missing");
  expect((await direct("/missing")).status).toBe(200);
});

it("finishes downloads against one revision and groups mixed types across batches", async () => {
  for (let i = 0; i < 28; i++) {
    await publishEntry(cookie, "page", "chapter-" + i);
    await publishEntry(cookie, "post", "story-" + i, { body_json: plain("Tide pools. ".repeat(1700)) });
  }
  await settleSite();
  const responses: Response[] = [];
  for (const path of ["/llms.txt", "/llms-full.txt", "/sitemap.xml", "/feed.xml", "/rss.xml", "/search-index.json"]) {
    const response = await direct(path);
    expect(response.status).toBe(200);
    responses.push(response);
  }
  await publishEntry(cookie, "post", "later");
  const [index, full, map, atom, rss, search] = await Promise.all(responses.map((r) => r.text()));
  for (const body of [index, full, map, atom, rss, search]) expect(body).not.toContain("/later");
  const groups = index!.split("Pages:\n");
  expect(groups).toHaveLength(2);
  expect(groups[0]!.match(/Title story-/g)).toHaveLength(28);
  expect(groups[0]).not.toContain("Title chapter-");
  expect(groups[1]!.match(/Title chapter-/g)).toHaveLength(28);
  // Exercise the cache-backed path and verify every response after the revision changes.
  expect(full!.length).toBeGreaterThan(512 * 1024);
  expect(full!.match(/Title (?:chapter|story)-[0-9]+/g)).toHaveLength(56);
  expect(map!.trim()).toMatch(/<\/urlset>$/);
  expect(atom!.trim()).toMatch(/<\/feed>$/);
  expect(rss!.trim()).toMatch(/<\/rss>$/);
  const paths = (JSON.parse(search!).entries as { p: string }[]).map((e) => e.p);
  expect(paths.filter((p) => p.startsWith("/story-"))).toHaveLength(28);
}, 90000);
