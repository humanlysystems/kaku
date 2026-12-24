import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { call, holdPublisher, settleSite, signedInAs } from "./helpers";
import { RATE_LIMITS } from "../src/config";
import { rateLimit } from "../src/limiter";
import { diffVersionLists } from "../src/publisher/summary";
import type { VersionList } from "../src/publisher/version";
import { plain as plainBody } from "./body";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
/** Lets the clock move on, so a save lands strictly after the moment before it. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

interface Draft {
  id: string;
  version: number;
}

async function draft(cookie: string, title: string, slug: string, body = "Some words here."): Promise<Draft> {
  const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
  const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
  return save(cookie, { id, version: entry.version }, { title, slug, body_json: plainBody(body) });
}

async function save(cookie: string, post: Draft, fields: Record<string, unknown>): Promise<Draft> {
  const saved = await call(`/ctrl/api/entries/${post.id}`, { method: "PUT", cookie, body: { version: post.version, ...fields } });
  expect(saved.status).toBe(200);
  return { id: post.id, version: (await json<{ version: number }>(saved)).version };
}

async function publish(cookie: string, post: Draft, scheduledFor?: string): Promise<Draft> {
  const response = await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version: post.version, ...(scheduledFor ? { scheduledFor } : {}) } });
  expect(response.status).toBe(200);
  return { id: post.id, version: (await json<{ version: number }>(response)).version };
}

describe("draft preview", () => {
  it("draws the working copy with the live theme, under admin-only headers", async () => {
    const cookie = await signedInAs("preview-owner@example.com", "owner");
    let post = await publish(cookie, await draft(cookie, "Preview walk", "preview-walk", "The published words."));
    await settleSite();
    post = await save(cookie, post, { title: "Preview walk, revised", body_json: plainBody("The unpublished words.") });

    const preview = await call(`/ctrl/preview/${post.id}`, { cookie });
    expect(preview.status).toBe(200);
    expect(preview.headers.get("Cache-Control")).toBe("no-store");
    expect(preview.headers.get("X-Robots-Tag")).toBe("noindex");
    const csp = preview.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("https://www.youtube-nocookie.com");
    expect(csp).not.toContain("challenges.cloudflare.com");
    const page = await preview.text();
    expect(page).toContain("The unpublished words.");
    expect(page).toContain('name="robots" content="noindex');
    // The comment form stays closed in a preview, so nothing on it posts.
    expect(page).not.toContain('action="/_kaku/forms/comment"');
    // The stylesheet links point at the preview's own stylesheets, not at whatever the live site version stored.
    expect(page).not.toContain("/_kaku/site/");
    expect(page).toMatch(/href="\/ctrl\/preview-styles\/[a-f0-9]{20}\.css"/);
    const live = await (await call("/preview-walk")).text();
    expect(live).toContain("The published words.");
  });

  it("draws a draft that was never published", async () => {
    const cookie = await signedInAs("preview-draft@example.com", "owner");
    const post = await draft(cookie, "Unseen draft", "unseen-draft", "Words nobody has read.");
    const preview = await call(`/ctrl/preview/${post.id}`, { cookie });
    expect(preview.status).toBe(200);
    expect(await preview.text()).toContain("Words nobody has read.");
    expect((await call("/unseen-draft")).status).toBe(404);
  });

  it("needs a sign-in and permission to edit the entry", async () => {
    const owner = await signedInAs("preview-owner2@example.com", "owner");
    const post = await draft(owner, "Private draft", "private-draft", "Secret words.");
    const anonymous = await call(`/ctrl/preview/${post.id}`);
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("Cache-Control")).toBe("no-store");
    expect(await anonymous.text()).not.toContain("Secret words.");
    const author = await signedInAs("preview-author@example.com", "author");
    const refused = await call(`/ctrl/preview/${post.id}`, { cookie: author });
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("Secret words.");
    expect((await call("/ctrl/preview/0123456789abcdef", { cookie: owner })).status).toBe(404);
  });
});

const previewStylesheetLinks = (page: string): string[] => [...page.matchAll(/href="(\/ctrl\/preview-styles\/[a-f0-9]{20}\.css)"/g)].map((match) => match[1]!);

describe("draft preview hardening", () => {
  it("bylines the entry's author, not the person previewing", async () => {
    const author = await signedInAs("byline-author@example.com", "author");
    await env.DB.prepare("UPDATE users SET name = 'Ada Writer' WHERE email = 'byline-author@example.com'").run();
    const post = await draft(author, "Whose words", "whose-words");
    const editor = await signedInAs("byline-editor@example.com", "editor");
    await env.DB.prepare("UPDATE users SET name = 'Eve Editor' WHERE email = 'byline-editor@example.com'").run();
    const page = await (await call(`/ctrl/preview/${post.id}`, { cookie: editor })).text();
    expect(page).toContain("Ada Writer");
    expect(page).not.toContain("Eve Editor");
  });

  it("limits previews per person", async () => {
    const cookie = await signedInAs("preview-limit@example.com", "owner");
    const post = await draft(cookie, "Many looks", "many-looks");
    const userId = (await env.DB.prepare("SELECT id FROM users WHERE email = 'preview-limit@example.com'").first<{ id: string }>())!.id;
    for (let hit = 0; hit < RATE_LIMITS.preview.limit; hit++) await rateLimit(env, "preview", [{ user: userId }]);
    const refused = await call(`/ctrl/preview/${post.id}`, { cookie });
    expect(refused.status).toBe(429);
    expect(await refused.text()).not.toContain("Some words here.");
  });

  it("has its stylesheet and fonts before the first publish and after a theme change", async () => {
    const cookie = await signedInAs("preview-styles@example.com", "owner");
    const post = await draft(cookie, "Styled draft", "styled-draft");
    const first = previewStylesheetLinks(await (await call(`/ctrl/preview/${post.id}`, { cookie })).text());
    expect(first).toHaveLength(2);
    const sheets = await Promise.all(first.map(async (href) => {
      const response = await call(href, { cookie });
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toContain("text/css");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      return response.text();
    }));
    const fontUrl = /url\("(\/_kaku\/themes\/[^"]+\.woff2)"\)/.exec(sheets.join("\n"))?.[1];
    expect(fontUrl).toBeTruthy();
    const font = await call(fontUrl!);
    expect(font.status).toBe(200);
    expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    // Signed out, the stylesheets are not served, and an unknown name answers 404.
    expect((await call(first[0]!)).status).toBe(401);
    expect((await call("/ctrl/preview-styles/0123456789abcdef0123.css", { cookie })).status).toBe(404);

    // Switching the theme in the published settings changes the links at once, with no site version built.
    const published = await env.DB.prepare("SELECT value_json FROM published_state WHERE key = 'settings'").first<{ value_json: string }>();
    const current = published ? (JSON.parse(published.value_json) as { settings: { appearance: { theme: string } } }).settings.appearance.theme : "";
    const other = current === "night" ? "minimal" : "night";
    if (published) {
      const value = JSON.parse(published.value_json) as { settings: { appearance: Record<string, unknown> } };
      value.settings.appearance = { ...value.settings.appearance, theme: other };
      await env.DB.prepare("UPDATE published_state SET value_json = ? WHERE key = 'settings'").bind(JSON.stringify(value)).run();
    } else {
      const appearance = await env.DB.prepare("SELECT value_json FROM settings WHERE key = 'appearance'").first<{ value_json: string }>();
      const value = { ...(appearance ? (JSON.parse(appearance.value_json) as Record<string, unknown>) : {}), theme: other };
      await env.DB.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('appearance', ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json").bind(JSON.stringify(value), new Date().toISOString()).run();
    }
    const after = previewStylesheetLinks(await (await call(`/ctrl/preview/${post.id}`, { cookie })).text());
    expect(after[0]).not.toBe(first[0]);
    expect((await call(after[0]!, { cookie })).status).toBe(200);
    if (published) await env.DB.prepare("UPDATE published_state SET value_json = ? WHERE key = 'settings'").bind(published.value_json).run();
  });
});

describe("edited since you scheduled", () => {
  it("reports when the working copy was saved after scheduling", async () => {
    const cookie = await signedInAs("sched-note@example.com", "owner");
    let post = await draft(cookie, "Short days", "short-days");
    await tick();
    post = await publish(cookie, post, new Date(Date.now() + 86_400_000).toISOString());
    const before = await json<{ scheduledCopy: { savedAt: string; editedSince: boolean } | null }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }));
    expect(before.scheduledCopy?.editedSince).toBe(false);
    expect(before.scheduledCopy?.savedAt).toBeTruthy();
    await tick();
    await save(cookie, post, { body_json: plainBody("An edit after scheduling.") });
    const after = await json<{ scheduledCopy: { savedAt: string; editedSince: boolean } | null }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }));
    expect(after.scheduledCopy).toEqual({ savedAt: before.scheduledCopy?.savedAt, editedSince: true });

    const plain = await draft(cookie, "Not scheduled", "not-scheduled");
    expect((await json<{ scheduledCopy: unknown }>(await call(`/ctrl/api/entries/${plain.id}`, { cookie }))).scheduledCopy).toBeNull();
  });
});

interface ListedVersion {
  id: string;
  generation: number;
  status: string;
  summary: string | null;
  by: string[];
}

describe("site version summaries and the Make live diff", () => {
  it("summarises each version once and lists what Make live changes", async () => {
    const cookie = await signedInAs("versions-owner@example.com", "owner");
    await publish(cookie, await draft(cookie, "First hill", "first-hill"));
    await settleSite();
    await publish(cookie, await draft(cookie, "Second hill", "second-hill"));
    await settleSite();

    const { versions } = await json<{ versions: ListedVersion[] }>(await call("/ctrl/api/site-versions", { cookie }));
    const sorted = [...versions].sort((a, b) => b.generation - a.generation);
    const [live, earlier] = sorted;
    expect(live?.status).toBe("live");
    expect(live?.summary).toBe("Published “Second hill”");
    expect(earlier?.summary).toBeTruthy();
    const stored = await env.DB.prepare("SELECT summary FROM site_versions WHERE id = ?").bind(live!.id).first<{ summary: string }>();
    expect(stored?.summary).toBe("Published “Second hill”");

    const diff = await json<{ added: string[]; removed: string[]; changed: string[]; titles: Record<string, string> }>(await call(`/ctrl/api/site-versions/${earlier!.id}/diff`, { cookie }));
    expect(diff.removed).toContain("/second-hill");
    expect(diff.titles["/second-hill"]).toBe("Second hill");
    expect(diff.added).not.toContain("/first-hill");
    expect(diff.changed).toContain("/");
    expect([...diff.added, ...diff.removed, ...diff.changed].some((path) => path.startsWith("/_kaku/site/"))).toBe(false);

    const author = await signedInAs("versions-author@example.com", "author");
    expect((await call(`/ctrl/api/site-versions/${earlier!.id}/diff`, { cookie: author })).status).toBe(403);
    expect((await call("/ctrl/api/site-versions/nope/diff", { cookie })).status).toBe(404);
  });

  it("names the people behind each version, and dates the texts and menus Make live brings back", async () => {
    const owner = await signedInAs("versions-by-owner@example.com", "owner");
    const editor = await signedInAs("versions-by-editor@example.com", "editor");
    await env.DB.prepare("UPDATE users SET name = CASE role WHEN 'editor' THEN 'Eda' ELSE '' END WHERE email LIKE 'versions-by-%'").run();
    const newest = async () => (await json<{ versions: ListedVersion[] }>(await call("/ctrl/api/site-versions", { cookie: owner }))).versions.sort((a, b) => b.generation - a.generation)[0]!;
    let post = await publish(owner, await draft(owner, "Third hill", "third-hill"));
    await settleSite();
    const first = await newest();
    expect(first.by).toEqual(["versions-by-owner@example.com"]);
    const { updated_at: firstText } = (await env.DB.prepare("SELECT json_extract(data_json, '$.updated_at') AS updated_at FROM entry_publications WHERE entry_id = ?").bind(post.id).first<{ updated_at: string }>())!;

    // Two people's changes that publish together share one version, in the order they were made.
    // The Publisher is held until both are in, or a slow run could build the first on its own.
    const releasePublisher = await holdPublisher();
    await publish(editor, await draft(editor, "Fourth hill", "fourth-hill"));
    await tick();
    post = await publish(owner, await save(owner, post, { body_json: plainBody("Other words.") }));
    expect((await call("/ctrl/api/menus/header", { method: "PUT", cookie: owner, body: { items: [{ label: "Hill", url: "/third-hill", children: [] }] } })).status).toBe(200);
    await releasePublisher();
    await settleSite();
    expect((await newest()).by).toEqual(["Eda", "versions-by-owner@example.com"]);

    const diff = await json<{ texts: Record<string, string>; menus: { location: string; savedAt: string | null }[] }>(await call(`/ctrl/api/site-versions/${first.id}/diff`, { cookie: owner }));
    expect(diff.texts).toEqual({ "/third-hill": firstText });
    expect(diff.menus).toEqual([{ location: "header", savedAt: null }]);

    // Once the menu changes again, the one that comes back has the date it was saved.
    const second = await newest();
    expect((await call("/ctrl/api/menus/header", { method: "PUT", cookie: owner, body: { items: [] } })).status).toBe(200);
    await settleSite();
    const { menus } = await json<typeof diff>(await call(`/ctrl/api/site-versions/${second.id}/diff`, { cookie: owner }));
    expect(menus).toEqual([{ location: "header", savedAt: expect.any(String) }]);
  });

  it("compares two version lists by path, object and redirect", () => {
    const object = (key: string) => ({ key, type: "text/html; charset=utf-8" });
    const live: VersionList = { id: "a", paths: { "/": object("1"), "/gone": object("2"), "/same": object("3"), "/_kaku/site/x.css": object("4") }, redirects: { "/old": { to: "/same", code: 301 } }, notFound: object("9") };
    const target: VersionList = { id: "b", paths: { "/": object("5"), "/same": object("3"), "/back": object("6"), "/_kaku/site/y.css": object("7") }, redirects: { "/old": { to: "/back", code: 301 } }, notFound: object("9") };
    expect(diffVersionLists(live, target)).toEqual({ added: ["/back"], removed: ["/gone"], changed: ["/", "/old"] });
    expect(diffVersionLists(null, target).added).toEqual(["/", "/back", "/old", "/same"]);
  });
});
