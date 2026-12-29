// Alt text saved in Media reaches the pages that show the file, as a change to the site and not at the next
// unrelated one. A file no visitor sees costs no build, and a run of edits costs one.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

let cookie = "";
const addFile = async (id: string): Promise<string> => {
  const owner = (await env.DB.prepare("SELECT id FROM users WHERE email = 'alt-text@example.com'").first<string>("id"))!;
  await env.DB.prepare(
    "INSERT INTO media (id, r2_key, folder, filename, mime, bytes, width, height, alt, sha256, variants_json, uploaded_by, uploaded_at) VALUES (?, ?, 'library', ?, 'image/jpeg', 10, 800, 600, 'Old words', ?, '[]', ?, '2026-12-28T00:00:00.000Z')",
  ).bind(id, `media/${id}.jpg`, `${id}.jpg`, id, owner).run();
  return id;
};
const setAlt = async (id: string, alt: string): Promise<void> => expect((await call(`/ctrl/api/media/${id}`, { method: "PUT", cookie, body: { alt } })).status).toBe(200);
const jobs = async (): Promise<number> => (await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs").first<number>("n"))!;

beforeAll(async () => {
  cookie = await signedInAs("alt-text@example.com", "owner");
});

describe("alt text saved in Media", () => {
  it("reaches a published post's cover", async () => {
    const cover = await addFile("alt-cover");
    await publishEntry(cookie, "post", "alt-text-cover", { cover_media_id: cover });
    await settleSite();
    await setAlt(cover, "A lighthouse at dusk");
    await settleSite();
    const page = await (await call("/alt-text-cover")).text();
    expect(page).toContain("A lighthouse at dusk");
    expect(page).not.toContain("Old words");
  });

  it("asks for no build when it is the same, or when visitors do not see the file", async () => {
    const unused = await addFile("alt-unused");
    const before = await jobs();
    await setAlt(unused, "Nobody sees this");
    await setAlt("alt-cover", "A lighthouse at dusk");
    expect(await jobs()).toBe(before);
  });

  it("asks for one build for edits made one after another", async () => {
    const { holdPublisher } = await import("./helpers");
    const release = await holdPublisher();
    const before = await jobs();
    for (const alt of ["A light", "A lighthouse", "A lighthouse in fog"]) await setAlt("alt-cover", alt);
    expect(await jobs()).toBe(before + 1);
    await release();
    await settleSite();
    expect(await (await call("/alt-text-cover")).text()).toContain("A lighthouse in fog");
  });

  it("reaches a cover that only the share picture setting shows", async () => {
    const share = await addFile("alt-share");
    expect((await call("/ctrl/api/settings/seo", { method: "PUT", cookie, body: { shareImageMediaId: share } })).status).toBe(200);
    await settleSite();
    const before = await jobs();
    await setAlt(share, "The site's card");
    expect(await jobs()).toBe(before + 1);
    await settleSite();
  });
});
