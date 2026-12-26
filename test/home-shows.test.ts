// Settings › Reading › "Your home page shows" (SettingsReading mockup): one section's latest posts,
// a static page, or the owner's own mix of blocks, each block at most once.

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { SettingsGroups } from "../src/db/settings";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

const readReading = async (cookie: string) => ((await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: SettingsGroups }).settings.reading;
const saveReading = (cookie: string, body: unknown) => call("/ctrl/api/settings/reading", { method: "PUT", cookie, body });
const homeHtml = async () => {
  await settleSite();
  return (await call("/")).text();
};

describe("what the home page shows", () => {
  it("draws the latest posts of a section, with its later pages linked, a static page, then the blocks", async () => {
    const cookie = await signedInAs("home-shows@site.example", "owner");
    for (const slug of ["first-post", "second-post", "third-post"]) await publishEntry(cookie, "post", slug);
    await publishEntry(cookie, "page", "welcome");
    const pageId = await publishEntry(cookie, "page", "about-us", { seo_title: "About us, in search", seo_description: "Who writes here." });
    const reading = await readReading(cookie);
    expect(reading.homeShows).toEqual({ kind: "mix" });

    expect((await saveReading(cookie, { ...reading, postsPerPage: 2, homeShows: { kind: "latest", section: "/blog" } })).status).toBe(200);
    const latest = await homeHtml();
    expect(latest).toContain("Title third-post");
    expect(latest).toContain("Title second-post");
    expect(latest).not.toContain("Title first-post");
    expect(latest).toContain("/blog/page/2");

    expect((await saveReading(cookie, { ...(await readReading(cookie)), homeShows: { kind: "page", entryId: pageId } })).status).toBe(200);
    const page = await homeHtml();
    expect(page).toContain("Title about-us");
    expect(page).not.toContain("Title third-post");
    // The page is drawn as its own address draws it, with its search title and description, and the
    // home page as the canonical address of both.
    expect(page).toContain("<title>About us, in search</title>");
    expect(page).toContain('content="Who writes here."');
    expect(page).toMatch(/<link rel="canonical" href="[^"]*\/">/);
    expect(await (await call("/about-us")).text()).toMatch(/<link rel="canonical" href="[^"]*\/">/);

    // A static page unpublished later gives way to the blocks instead of an empty home page.
    const { entry: shown } = (await (await call(`/ctrl/api/entries/${pageId}`, { cookie })).json()) as { entry: { version: number } };
    expect((await call(`/ctrl/api/entries/${pageId}/unpublish`, { cookie, body: { version: shown.version } })).status).toBe(200);
    expect(await homeHtml()).toContain("Title third-post");
    expect((await readReading(cookie)).homeShows).toEqual({ kind: "page", entryId: pageId });

    // The blocks are kept while another choice is on, so switching back brings them back.
    const mix = await readReading(cookie);
    expect(mix.home).toEqual(reading.home);
    expect((await saveReading(cookie, { ...mix, homeShows: { kind: "mix" } })).status).toBe(200);
    expect(await homeHtml()).toContain("Title third-post");
  });

  it("refuses the same block twice and latest posts from a section that lists projects", async () => {
    const cookie = await signedInAs("home-shows-2@site.example", "owner");
    const reading = await readReading(cookie);
    const twice = await saveReading(cookie, { ...reading, home: [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }, { kind: "latest", section: "/blog", count: 3 }] });
    expect(twice.status).toBe(400);
    expect(await twice.text()).toContain("once");
    expect((await saveReading(cookie, { ...reading, home: [{ kind: "intro" }, { kind: "intro" }] })).status).toBe(400);

    const work = { path: "/work", name: "Work", type: "project", layout: "grid", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
    const projects = await saveReading(cookie, { ...reading, sections: [...reading.sections, work], homeShows: { kind: "latest", section: "/work" } });
    expect(projects.status).toBe(400);
    expect(await projects.text()).toContain("lists posts");

    // A static home page must be a published page: not a post, a draft page or an unknown ID.
    const post = await publishEntry(cookie, "post", "not-a-page");
    const { id: draftPage } = (await (await call("/ctrl/api/entries", { body: { type: "page" }, cookie })).json()) as { id: string };
    for (const entryId of [post, draftPage, "no-such-entry"]) {
      const refused = await saveReading(cookie, { ...reading, homeShows: { kind: "page", entryId } });
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain("published page");
    }
  });

  it("reads settings saved before the choice: one page block was a static page, anything else a mix", async () => {
    const cookie = await signedInAs("home-shows-3@site.example", "owner");
    const { homeShows: _dropped, ...reading } = await readReading(cookie);
    const storeOlder = (home: unknown) => env.DB.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('reading', ?, '2026-01-01T00:00:00Z') ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json").bind(JSON.stringify({ ...reading, home })).run();
    await storeOlder([{ kind: "page", entryId: "older-page" }]);
    expect((await readReading(cookie)).homeShows).toEqual({ kind: "page", entryId: "older-page" });
    await storeOlder([{ kind: "intro" }]);
    expect((await readReading(cookie)).homeShows).toEqual({ kind: "mix" });
  });
});
