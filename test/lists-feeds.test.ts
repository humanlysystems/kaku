import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

type Reading = Record<string, unknown>;

async function readingOf(owner: string): Promise<Reading> {
  return (await json<{ settings: { reading: Reading } }>(await call("/ctrl/api/settings", { cookie: owner }))).settings.reading;
}

const saveReading = async (owner: string, changes: Reading) => expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie: owner, body: { ...(await readingOf(owner)), ...changes } })).status).toBe(200);

/** Publishes posts one after another so each is newer than the last. */
async function publishInOrder(cookie: string, slugs: string[], extra: (slug: string) => Record<string, unknown> = () => ({})): Promise<string[]> {
  const ids: string[] = [];
  for (const slug of slugs) {
    ids.push(await publishEntry(cookie, "post", slug, extra(slug)));
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return ids;
}

describe("pinned posts", () => {
  it("lists every pinned post first in its section, newest first, then the rest", { timeout: 30_000 }, async () => {
    const editor = await signedInAs("pinned-editor@site.example", "editor");
    await publishInOrder(editor, ["pin-old", "plain-old", "pin-new", "plain-new"], (slug) => ({ pinned: slug.startsWith("pin-"), tags: ["pinning"] }));
    await settleSite();
    const html = await (await call("/blog")).text();
    const order = ["pin-new", "pin-old", "plain-new", "plain-old"].map((slug) => html.indexOf(`Title ${slug}`));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("filters Posts by Pinned and counts pinned posts apart from the statuses", { timeout: 30_000 }, async () => {
    const editor = await signedInAs("pinned-filter@site.example", "editor");
    const [pinned] = await publishInOrder(editor, ["filter-pinned", "filter-plain"], (slug) => ({ pinned: slug === "filter-pinned" }));
    const list = await json<{ entries: { id: string; pinned: number }[]; counts: Record<string, number> }>(await call("/ctrl/api/entries?type=post&status=pinned", { cookie: editor }));
    expect(list.entries.length).toBeGreaterThan(0);
    expect(list.entries.every((entry) => entry.pinned === 1)).toBe(true);
    expect(list.entries.map((entry) => entry.id)).toContain(pinned);
    const pinnedTotal = await env.DB.prepare("SELECT COUNT(*) AS n FROM entries WHERE type = 'post' AND pinned = 1 AND deleted_at IS NULL").first<number>("n");
    expect(list.counts.pinned).toBe(pinnedTotal);
  });

  it("does not let an author pin a post", async () => {
    const author = await signedInAs("pinned-author@site.example", "author");
    const id = await publishEntry(author, "post", "author-cannot-pin", { pinned: true });
    expect(await env.DB.prepare("SELECT pinned FROM entries WHERE id = ?").bind(id).first("pinned")).toBe(0);
  });
});

describe("counts in render data", () => {
  it("gives each section its total and each tag its number of posts", { timeout: 30_000 }, async () => {
    const editor = await signedInAs("counts-editor@site.example", "editor");
    await publishInOrder(editor, ["count-a", "count-b"], () => ({ tags: ["counted-tag"] }));
    await settleSite();
    const { readBuildInput } = await import("../src/publisher/build");
    const { renderData } = await import("../src/render/site");
    const base = renderData(await readBuildInput(env));
    const tag = base.site.tags.find((term) => term.slug === "counted-tag");
    expect(tag).toMatchObject({ count: 2, path: "/tag/counted-tag", feedPath: "/tag/counted-tag/feed.xml" });
    const posts = await env.DB.prepare("SELECT COUNT(*) AS n FROM entries WHERE type = 'post' AND status = 'published' AND section = '/blog' AND deleted_at IS NULL").first<number>("n");
    expect(base.sections.find((section) => section.path === "/blog")?.total).toBe(posts);
    expect(base.entries.find((entry) => entry.path.endsWith("/count-a"))?.tags[0]?.count).toBe(2);
  });
});

describe("feeds", () => {
  it("serves Atom and RSS for the site, Atom for each section and tag, and redirects /feed and /rss", { timeout: 30_000 }, async () => {
    const owner = await signedInAs("feeds-owner@site.example", "owner");
    await publishInOrder(owner, ["feed-one", "feed-two", "feed-three"], () => ({ tags: ["feed-tag"], excerpt: "" }));
    await saveReading(owner, { feedItems: 10, feedContent: "excerpt" });
    await settleSite();

    const atom = await call("/feed.xml");
    expect(atom.headers.get("Content-Type")).toContain("application/atom+xml");
    const rss = await call("/rss.xml");
    expect(rss.status).toBe(200);
    expect(rss.headers.get("Content-Type")).toContain("application/rss+xml");
    const rssText = await rss.text();
    expect(rssText).toContain('<rss version="2.0"');
    expect(rssText).toContain("Title feed-three");
    // Summary falls back to the first paragraph when a post has no excerpt.
    expect(rssText).toContain("<description>Some words here.</description>");
    expect(rssText).not.toContain("content:encoded>");

    for (const old of ["/feed", "/rss"]) {
      const moved = await call(old);
      expect(moved.status).toBe(301);
      expect(moved.headers.get("Location")).toBe("/rss.xml");
    }
    const section = await (await call("/blog/feed.xml")).text();
    expect(section).toContain('<link rel="self" href="http://localhost:8787/blog/feed.xml"/>');
    expect(section).toContain("Title feed-one");
    const tag = await (await call("/tag/feed-tag/feed.xml")).text();
    expect(tag).toContain("Tagged feed-tag");
    expect(tag.match(/<entry>/g)).toHaveLength(3);

    const blog = await (await call("/blog")).text();
    expect(blog).toContain('href="/feed.xml"');
    expect(blog).toContain('href="/blog/feed.xml"');
    expect(await (await call("/tag/feed-tag")).text()).toContain('href="/tag/feed-tag/feed.xml"');
  });

  it("keeps as many items as Settings › Reading asks for, and refuses other counts", { timeout: 30_000 }, async () => {
    const owner = await signedInAs("feeds-items@site.example", "owner");
    await publishInOrder(owner, Array.from({ length: 11 }, (_, index) => `feed-many-${index}`));
    await saveReading(owner, { feedItems: 10, feedContent: "full" });
    await settleSite();
    const atom = await (await call("/feed.xml")).text();
    expect(atom.match(/<entry>/g)).toHaveLength(10);
    expect(atom).toContain('<content type="html">');
    expect((await call("/rss.xml").then((response) => response.text())).match(/<item>/g)).toHaveLength(10);
    const refused = await call("/ctrl/api/settings/reading", { method: "PUT", cookie: owner, body: { ...(await readingOf(owner)), feedItems: 15 } });
    expect(refused.status).toBe(400);
    await saveReading(owner, { feedItems: 20 });
  });
});
