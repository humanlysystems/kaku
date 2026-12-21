import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { call, settleSite, signedInAs } from "./helpers";
import { diffVersionLists } from "../src/publisher/summary";
import type { VersionList } from "../src/publisher/version";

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
  return save(cookie, { id, version: entry.version }, { title, slug, body_md: body });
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
    post = await save(cookie, post, { title: "Preview walk, revised", body_md: "The unpublished words." });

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
    // The stylesheet links are the live site version's content-named theme files.
    const live = await (await call("/preview-walk")).text();
    const stylesheet = /href="(\/_kaku\/site\/[a-f0-9]+\.css)"/.exec(live)?.[1];
    expect(stylesheet).toBeTruthy();
    expect(page).toContain(stylesheet!);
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
    await save(cookie, post, { body_md: "An edit after scheduling." });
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

  it("compares two version lists by path, object and redirect", () => {
    const object = (key: string) => ({ key, type: "text/html; charset=utf-8" });
    const live: VersionList = { id: "a", paths: { "/": object("1"), "/gone": object("2"), "/same": object("3"), "/_kaku/site/x.css": object("4") }, redirects: { "/old": { to: "/same", code: 301 } }, notFound: object("9") };
    const target: VersionList = { id: "b", paths: { "/": object("5"), "/same": object("3"), "/back": object("6"), "/_kaku/site/y.css": object("7") }, redirects: { "/old": { to: "/back", code: 301 } }, notFound: object("9") };
    expect(diffVersionLists(live, target)).toEqual({ added: ["/back"], removed: ["/gone"], changed: ["/", "/old"] });
    expect(diffVersionLists(null, target).added).toEqual(["/", "/back", "/old", "/same"]);
  });
});
