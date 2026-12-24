import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createExecutionContext } from "cloudflare:test";
import type { ApiContext } from "../src/api/context";
import { addRedirect } from "../src/api/redirects";
import { readSession } from "../src/auth/sessions";
import { REDIRECT_LIMITS } from "../src/config";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

interface Listed {
  redirects: { from: string; to: string; source: string }[];
  total: number;
  pageSize: number;
}

const add = (cookie: string, from: string, to: string) => call("/ctrl/api/redirects", { cookie, body: { from, to } });
const list = async (cookie: string, query = ""): Promise<Listed> => json<Listed>(await call(`/ctrl/api/redirects${query}`, { cookie }));
const remove = (cookie: string, from: string) => call(`/ctrl/api/redirects?from=${encodeURIComponent(from)}`, { method: "DELETE", cookie });

describe("Settings › Reading › Redirects", () => {
  it("adds a redirect by hand, serves it as a 301 and removes it again", { timeout: 30_000 }, async () => {
    const owner = await signedInAs("redirects-owner@site.example", "owner");
    expect((await add(owner, "/old-hand", "/somewhere-new")).status).toBe(201);
    expect((await add(owner, "/old-away", "https://elsewhere.example/page")).status).toBe(201);
    await settleSite();
    const moved = await call("/old-hand");
    expect(moved.status).toBe(301);
    expect(moved.headers.get("Location")).toBe("/somewhere-new");
    expect((await call("/old-away")).headers.get("Location")).toBe("https://elsewhere.example/page");

    const found = await list(owner, "?q=old-hand");
    expect(found.total).toBe(1);
    expect(found.redirects[0]).toEqual({ from: "/old-hand", to: "/somewhere-new", source: "manual" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'redirect_added' AND target = '/old-hand'").first("n")).toBe(1);

    expect((await remove(owner, "/old-hand")).status).toBe(200);
    expect((await remove(owner, "/old-hand")).status).toBe(404);
    await settleSite();
    expect((await call("/old-hand")).status).toBe(404);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM path_owners WHERE path = '/old-hand'").first("n")).toBe(0);
  });

  it("puts a hand-added redirect through the same address checks as an entry", { timeout: 30_000 }, async () => {
    const owner = await signedInAs("redirects-checks@site.example", "owner");
    await publishEntry(owner, "page", "taken-page");
    expect((await add(owner, "/taken-page", "/elsewhere")).status).toBe(409);
    expect((await add(owner, "/", "/elsewhere")).status).toBe(409);
    expect((await add(owner, "/media/photo.jpg", "/elsewhere")).status).toBe(409);
    expect((await add(owner, "/feed.xml", "/elsewhere")).status).toBe(409);
    expect((await add(owner, "/blog", "/elsewhere")).status).toBe(409);
    expect((await add(owner, "/blog/old", "/elsewhere")).status).toBe(409);
    expect((await add(owner, "/ctrl/x", "/elsewhere")).status).toBe(409);
    expect((await add(owner, "/with?query=1", "/elsewhere")).status).toBe(400);
    expect((await add(owner, "https://elsewhere.example/x", "/elsewhere")).status).toBe(400);
    expect((await add(owner, "/to-admin", "/ctrl/api/me")).status).toBe(400);
    expect((await add(owner, "/to-script", "javascript:alert(1)")).status).toBe(400);
    expect((await add(owner, "/to-tag", "/tag/walking")).status).toBe(201);

    expect((await add(owner, "/same", "/same")).status).toBe(400);
    expect((await add(owner, "/loop-a", "/loop-b")).status).toBe(201);
    expect((await add(owner, "/loop-b", "/loop-c")).status).toBe(201);
    expect((await add(owner, "/loop-c", "/loop-a")).status).toBe(400);
    expect((await add(owner, "/loop-a", "/other")).status).toBe(409);
    // The www. and http:// forms of the site's own host come back to the site, so they close loops too.
    expect((await add(owner, "/www-a", "https://www.localhost:8787/www-b")).status).toBe(201);
    expect((await add(owner, "/www-b", "/www-a")).status).toBe(400);

    // A redirect keeps its address from new entries too.
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "page" }, cookie: owner }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie: owner }));
    const clash = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie: owner, body: { version: entry.version, title: "Clash", slug: "loop-a" } });
    expect(clash.status).toBe(409);
    expect(await clash.text()).toContain("A redirect in Settings › Reading uses that address.");
  });

  it("lists an entry's address change and lets the owner remove it", { timeout: 30_000 }, async () => {
    const owner = await signedInAs("redirects-moves@site.example", "owner");
    const id = await publishEntry(owner, "page", "moving-page");
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie: owner }));
    const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie: owner, body: { version: entry.version, slug: "moved-page" } });
    const { version } = await json<{ version: number }>(saved);
    expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie: owner, body: { version } })).status).toBe(200);
    await settleSite();
    expect((await call("/moving-page")).headers.get("Location")).toBe("/moved-page");

    const found = await list(owner, "?q=moving-page");
    expect(found.redirects).toEqual([{ from: "/moving-page", to: "/moved-page", source: "address_change" }]);
    // An address saved but not published yet is not where visitors land, so the panel keeps the published one.
    const { entry: published } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie: owner }));
    expect((await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie: owner, body: { version: published.version, slug: "moved-again" } })).status).toBe(200);
    expect((await list(owner, "?q=moving-page")).redirects).toEqual([{ from: "/moving-page", to: "/moved-page", source: "address_change" }]);
    expect((await remove(owner, "/moving-page")).status).toBe(200);
    await settleSite();
    expect((await call("/moving-page")).status).toBe(404);
  });

  it("refuses a chain still unresolved after the hop limit", { timeout: 60_000 }, async () => {
    const owner = await signedInAs("redirects-long@site.example", "owner");
    for (let hop = 0; hop < REDIRECT_LIMITS.maxHops; hop++) expect((await add(owner, `/hop-${hop}`, `/hop-${hop + 1}`)).status).toBe(201);
    // /hop-0 now reaches /hop-20 in 20 hops and stops there, so one more in front still resolves.
    expect((await add(owner, "/hop-start", "/hop-0")).status).toBe(201);
    // A redirect from /hop-20 onwards makes the chain from /hop-start longer than the limit can follow.
    expect((await add(owner, "/hop-20", "/hop-end")).status).toBe(201);
    const refused = await add(owner, "/hop-before", "/hop-start");
    expect(refused.status).toBe(400);
    expect(await env.DB.prepare("SELECT 1 FROM path_owners WHERE path = '/hop-before'").first()).toBeNull();
  });

  it("checks for a loop inside the batch that adds the redirect", { timeout: 30_000 }, async () => {
    const owner = await signedInAs("redirects-race@site.example", "owner");
    // The reciprocal redirect lands after the request's own check, as a racing request's would.
    await env.DB.prepare("INSERT INTO redirects (from_path, match, to_url, code, source, created_at) VALUES ('/race-b', 'exact', '/race-a', 301, 'manual', ?)").bind(new Date().toISOString()).run();
    const session = await readSession(env.DB, new Request(env.SITE_ORIGIN, { headers: { Cookie: owner } }));
    const context: ApiContext = { request: new Request(`${env.SITE_ORIGIN}/ctrl/api/redirects`, { method: "POST" }), env, ctx: createExecutionContext(), url: new URL(`${env.SITE_ORIGIN}/ctrl/api/redirects`), adminPath: "/ctrl", session, ip: "2001:db8::1" };
    expect(await addRedirect(context, { from: "/race-a", to: "/race-b", source: "manual" })).toBe("loop");
    expect(await env.DB.prepare("SELECT 1 FROM redirects WHERE from_path = '/race-a'").first()).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM path_owners WHERE path = '/race-a'").first()).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM audit_log WHERE action = 'redirect_added' AND target = '/race-a'").first()).toBeNull();
  });

  it("is for owners only, and pages through long lists", { timeout: 60_000 }, async () => {
    const owner = await signedInAs("redirects-paging@site.example", "owner");
    const editor = await signedInAs("redirects-editor@site.example", "editor");
    expect((await call("/ctrl/api/redirects", { cookie: editor })).status).toBe(403);
    expect((await add(editor, "/editor-try", "/x")).status).toBe(403);
    for (let index = 0; index < 27; index++) expect((await add(owner, `/paged-${String(index).padStart(2, "0")}`, "/target")).status).toBe(201);
    const first = await list(owner, "?q=paged-");
    expect(first.total).toBe(27);
    expect(first.redirects).toHaveLength(first.pageSize);
    const second = await list(owner, `?q=paged-&offset=${first.pageSize}`);
    expect(second.redirects.map((row) => row.from)).toEqual(["/paged-25", "/paged-26"]);
  });

  it("keeps hand-added redirects when an earlier site version is made live", { timeout: 30_000 }, async () => {
    const owner = await signedInAs("redirects-live@site.example", "owner");
    await publishEntry(owner, "page", "before-redirect");
    await settleSite();
    const before = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<string>("id");
    expect((await add(owner, "/kept-on-restore", "/target")).status).toBe(201);
    await settleSite();
    expect((await call(`/ctrl/api/site-versions/${before}/make-live`, { cookie: owner, body: {} })).status).toBe(202);
    await settleSite();
    expect((await call("/kept-on-restore")).headers.get("Location")).toBe("/target");
    expect((await list(owner, "?q=kept-on-restore")).total).toBe(1);
  });
});
