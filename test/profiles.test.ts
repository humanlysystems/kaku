import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { PROFILE_LIMITS } from "../src/config";
import { randomId } from "../src/lib/crypto";
import { authorSlugs, type ProfileRow } from "../src/content/profiles";
import { addUser, call, publishEntry, settleSite, signedInAs } from "./helpers";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

interface ProfileView {
  name: string;
  bio: string;
  website: string;
  social: Record<string, string>;
  slug: string;
  path: string;
  showBox: boolean;
  photo: { id: string } | null;
}

const readProfile = async (cookie: string, path = "/ctrl/api/me/profile"): Promise<ProfileView> => (await json<{ profile: ProfileView }>(await call(path, { cookie }))).profile;

const saveProfile = (cookie: string, changes: Partial<ProfileView> & { photoMediaId?: string | null }, path = "/ctrl/api/me/profile") =>
  readProfile(cookie, path).then((current) => call(path, { method: "PUT", cookie, body: { ...current, photoMediaId: current.photo?.id ?? null, ...changes } }));

const addImage = async (width: number, height: number, mime = "image/jpeg"): Promise<string> => {
  const id = randomId();
  const uploader = await addUser(`uploader-${id}@site.example`, "author");
  await env.DB.prepare("INSERT INTO media (id, r2_key, filename, mime, bytes, width, height, sha256, variants_json, uploaded_by, uploaded_at) VALUES (?, ?, 'face.jpg', ?, 100, ?, ?, ?, '[]', ?, ?)")
    .bind(id, `media/${id}.jpg`, mime, width, height, id, uploader, new Date().toISOString())
    .run();
  return id;
};

describe("author slugs", () => {
  const row = (id: string, name: string, slug: string | null, created: string): ProfileRow => ({ id, name, bio: "", website: "", social_json: "{}", author_slug: slug, author_box: 1, photo_media_id: null, created_at: created });

  it("keeps a saved slug, works one out from the name otherwise, and numbers repeats by who joined first", () => {
    const slugs = authorSlugs([row("a", "Sam Lee", null, "2026-01-02"), row("b", "Sam Lee", null, "2026-01-01"), row("c", "Anyone", "sam-lee-2", "2026-01-03"), row("d", "", null, "2026-01-04")]);
    expect(slugs.get("c")).toBe("sam-lee-2");
    expect(slugs.get("b")).toBe("sam-lee");
    expect(slugs.get("a")).toBe("sam-lee-3");
    expect(slugs.get("d")).toBe("author");
  });

  it("cuts a long name short so a numbered repeat stays within the slug limit", () => {
    const long = "A".repeat(PROFILE_LIMITS.authorSlugChars + 10);
    const slugs = authorSlugs(Array.from({ length: 11 }, (_, index) => row(`p${index}`, long, null, `2026-01-${String(index + 1).padStart(2, "0")}`)));
    for (const slug of slugs.values()) expect(slug.length).toBeLessThanOrEqual(PROFILE_LIMITS.authorSlugChars);
    expect(slugs.get("p1")).toBe(`${"a".repeat(PROFILE_LIMITS.authorSlugChars - 2)}-2`);
    expect(slugs.get("p10")).toBe(`${"a".repeat(PROFILE_LIMITS.authorSlugChars - 3)}-11`);
    expect(new Set(slugs.values()).size).toBe(11);
  });
});

describe("Your account › Profile", () => {
  it("saves a profile and refuses what the screen refuses", async () => {
    const cookie = await signedInAs("profile-rules@site.example", "author");
    expect((await saveProfile(cookie, { name: "Robin Vale", bio: "Writes about walking.", website: "https://robin.example", slug: "robin-vale", social: { github: "robinvale" } })).status).toBe(200);
    const saved = await readProfile(cookie);
    expect(saved).toMatchObject({ name: "Robin Vale", bio: "Writes about walking.", website: "https://robin.example", slug: "robin-vale", path: "/author/robin-vale", social: { github: "robinvale" }, showBox: true });

    const tooLong = await saveProfile(cookie, { bio: "x".repeat(201) });
    expect(tooLong.status).toBe(400);
    expect(await tooLong.text()).toContain("Shorten the bio to 200 characters to save.");
    expect((await saveProfile(cookie, { bio: "x".repeat(200) })).status).toBe(200);
    expect((await saveProfile(cookie, { website: "javascript:alert(1)" })).status).toBe(400);
    expect((await saveProfile(cookie, { slug: "Robin Vale" })).status).toBe(400);
    expect((await saveProfile(cookie, { slug: "robin--vale" })).status).toBe(400);
    expect((await saveProfile(cookie, { slug: "" })).status).toBe(400);
    expect((await saveProfile(cookie, { slug: "a".repeat(61) })).status).toBe(400);
    expect((await saveProfile(cookie, { social: { github: "has spaces" } })).status).toBe(400);
    expect((await saveProfile(cookie, { social: { myspace: "robin" } as Record<string, string> })).status).toBe(400);
  });

  it("keeps author page addresses unique, counting addresses worked out from names", async () => {
    const first = await signedInAs("slug-first@site.example", "author");
    const second = await signedInAs("slug-second@site.example", "author");
    expect((await saveProfile(first, { slug: "unique-writer" })).status).toBe(200);
    const taken = await saveProfile(second, { slug: "unique-writer" });
    expect(taken.status).toBe(409);
    expect(await taken.text()).toContain("Another person’s author page uses this address. Pick a different one.");

    const unsaved = await addUser("slug-unsaved@site.example", "author");
    await env.DB.prepare("UPDATE users SET name = 'Quiet Unsaved' WHERE id = ?").bind(unsaved).run();
    expect((await saveProfile(second, { slug: "quiet-unsaved" })).status).toBe(409);
  });

  it("takes a photo only when it is square and at least 400 pixels each side, and marks it in use", async () => {
    const cookie = await signedInAs("profile-photo@site.example", "author");
    expect((await saveProfile(cookie, { photoMediaId: await addImage(399, 399) })).status).toBe(400);
    expect((await saveProfile(cookie, { photoMediaId: await addImage(800, 600) })).status).toBe(400);
    expect((await saveProfile(cookie, { photoMediaId: await addImage(800, 800, "application/pdf") })).status).toBe(400);
    const square = await addImage(800, 800);
    expect((await saveProfile(cookie, { photoMediaId: square })).status).toBe(200);
    expect((await readProfile(cookie)).photo?.id).toBe(square);
    expect(await env.DB.prepare("SELECT ref_id FROM media_refs WHERE media_id = ?").bind(square).first("ref_id")).toMatch(/^profile:/);
    expect((await saveProfile(cookie, { photoMediaId: null })).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM media_refs WHERE media_id = ?").bind(square).first("n")).toBe(0);
  });
});

describe("an owner editing someone's profile", () => {
  it("lets only owners do it and records it under the owner's name", async () => {
    const owner = await signedInAs("profile-owner@site.example", "owner");
    const editor = await signedInAs("profile-editor@site.example", "editor");
    const targetId = await addUser("profile-target@site.example", "author");
    expect((await call(`/ctrl/api/users/${targetId}/profile`, { cookie: editor })).status).toBe(403);
    expect((await call(`/ctrl/api/users/${targetId}/profile`, { method: "PUT", cookie: editor, body: { name: "Test", slug: "test-target", bio: "Not mine" } })).status).toBe(403);

    expect((await saveProfile(owner, { bio: "Edited by an owner." }, `/ctrl/api/users/${targetId}/profile`)).status).toBe(200);
    expect(await env.DB.prepare("SELECT bio FROM users WHERE id = ?").bind(targetId).first("bio")).toBe("Edited by an owner.");
    const ownerId = await env.DB.prepare("SELECT id FROM users WHERE email = 'profile-owner@site.example'").first<string>("id");
    const audit = await env.DB.prepare("SELECT user_id, target FROM audit_log WHERE action = 'profile_updated' AND target LIKE ?").bind(`${targetId}:%`).first<{ user_id: string; target: string }>();
    expect(audit).toEqual({ user_id: ownerId, target: `${targetId}:bio` });
  });
});

describe("author pages", () => {
  it("lists an author's published posts at their address, gives entries their profile, and follows profile changes", { timeout: 30_000 }, async () => {
    const cookie = await signedInAs("author-page@site.example", "editor");
    expect((await saveProfile(cookie, { name: "Morgan Hale", slug: "morgan-hale", bio: "Notes from the hills.", showBox: false })).status).toBe(200);
    await publishEntry(cookie, "post", "hill-notes");
    await publishEntry(cookie, "page", "hill-page");
    await settleSite();

    const page = await call("/author/morgan-hale");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Morgan Hale");
    expect(html).toContain("Title hill-notes");
    expect(html).not.toContain("Title hill-page");

    const input = await import("../src/publisher/build").then(({ readBuildInput }) => readBuildInput(env));
    const authorId = await env.DB.prepare("SELECT id FROM users WHERE email = 'author-page@site.example'").first<string>("id");
    expect(input.authors?.[authorId!]).toMatchObject({ name: "Morgan Hale", slug: "morgan-hale", bio: "Notes from the hills.", showBox: false });
    expect(JSON.stringify(input.authors)).not.toContain("author-page@site.example");
    const { renderData } = await import("../src/render/site");
    const written = renderData(input).entries.find((entry) => entry.path.endsWith("/hill-notes"));
    expect(written?.author).toBe("Morgan Hale");
    expect(written?.authorProfile).toMatchObject({ name: "Morgan Hale", slug: "morgan-hale", path: "/author/morgan-hale", bio: "Notes from the hills.", showBox: false, photo: null, website: null, social: [] });

    expect((await saveProfile(cookie, { slug: "morgan-h" })).status).toBe(200);
    await settleSite();
    expect((await call("/author/morgan-h")).status).toBe(200);
    expect((await call("/author/morgan-hale")).status).toBe(404);
  });

  it("paginates an author page like a tag page", { timeout: 30_000 }, async () => {
    const cookie = await signedInAs("author-pages@site.example", "editor");
    expect((await saveProfile(cookie, { name: "Paged Writer", slug: "paged-writer" })).status).toBe(200);
    const owner = await signedInAs("author-pages-owner@site.example", "owner");
    const { settings } = await json<{ settings: { reading: Record<string, unknown> } }>(await call("/ctrl/api/settings", { cookie: owner }));
    expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie: owner, body: { ...settings.reading, postsPerPage: 1 } })).status).toBe(200);
    await publishEntry(cookie, "post", "paged-one");
    await publishEntry(cookie, "post", "paged-two");
    await settleSite();
    expect((await call("/author/paged-writer")).status).toBe(200);
    expect((await call("/author/paged-writer/page/2")).status).toBe(200);
    expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie: owner, body: { ...settings.reading } })).status).toBe(200);
  });
});
