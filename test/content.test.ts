import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { KEEP, MEDIA_LIMITS, RATE_LIMITS } from "../src/config";
import { rateLimit } from "../src/limiter";
import { sniffMedia } from "../src/media/sniff";
import { call, signedInAs } from "./helpers";
import { plain } from "./body";
import { PLACED_PNG } from "./photo-fixtures";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

async function newPost(cookie: string, type = "post"): Promise<{ id: string; version: number }> {
  const created = await call("/ctrl/api/entries", { body: { type }, cookie });
  expect(created.status).toBe(201);
  const { id } = await json<{ id: string }>(created);
  const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
  return { id, version: entry.version };
}

const png = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
};
const GIF_1X1 = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b]);
const jpeg = (width: number, height: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
/** The same JPEG with an Exif block that says how a viewer turns it (tag 0x0112), in either byte order. */
function photoTurned(orientation: number, bigEndian: boolean): Uint8Array {
  const exif = new Uint8Array(36);
  const view = new DataView(exif.buffer);
  view.setUint16(0, 0xffe1);
  view.setUint16(2, 34);
  exif.set(new TextEncoder().encode("Exif\0\0"), 4);
  exif.set(new TextEncoder().encode(bigEndian ? "MM" : "II"), 10);
  view.setUint16(12, 42, !bigEndian);
  view.setUint32(14, 8, !bigEndian);
  view.setUint16(18, 1, !bigEndian);
  view.setUint16(20, 0x0112, !bigEndian);
  view.setUint16(22, 3, !bigEndian);
  view.setUint32(24, 1, !bigEndian);
  view.setUint16(28, orientation, !bigEndian);
  const plain = jpeg(1200, 800);
  return new Uint8Array([...plain.subarray(0, 2), ...exif, ...plain.subarray(2)]);
}
const webp = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(30);
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  bytes.set(new TextEncoder().encode("WEBPVP8L"), 8);
  bytes[16] = 5;
  bytes[20] = 0x2f;
  new DataView(bytes.buffer).setUint32(21, (width - 1) | ((height - 1) << 14), true);
  return bytes;
};

describe("media type and size checks", () => {
  it("reads sizes from the file and refuses SVG and oversized images", () => {
    expect(sniffMedia(png(640, 480))).toMatchObject({ kind: "png", width: 640, height: 480 });
    expect(sniffMedia(GIF_1X1)).toMatchObject({ kind: "gif", width: 1, height: 1, frames: 1 });
    expect(sniffMedia(jpeg(1200, 800))).toMatchObject({ kind: "jpeg", width: 1200, height: 800 });
    // An upright phone photo is stored on its side with a note to turn it: its size is the one it is shown at.
    for (const bigEndian of [true, false]) {
      expect(sniffMedia(photoTurned(6, bigEndian))).toMatchObject({ width: 800, height: 1200 });
      expect(sniffMedia(photoTurned(3, bigEndian))).toMatchObject({ width: 1200, height: 800 });
    }
    // So is a PNG that a phone or an editor turned.
    expect(sniffMedia(PLACED_PNG)).toMatchObject({ kind: "png", width: 16, height: 24 });
    expect(sniffMedia(webp(600, 400))).toMatchObject({ kind: "webp", width: 600, height: 400 });
    expect(() => sniffMedia(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toThrow("SVG");
    expect(() => sniffMedia(png(MEDIA_LIMITS.maxDimension + 1, 10))).toThrow("at most");
  });

  it("stops counting GIF frames at the limit", () => {
    const frame = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
    const frames = Array.from({ length: MEDIA_LIMITS.maxFrames + 1 }, () => frame).flat();
    const gif = new Uint8Array([...GIF_1X1.subarray(0, 13), ...frames, 0x3b]);
    expect(() => sniffMedia(gif)).toThrow("frames");
  });
});

describe("entries", () => {
  it("creates, autosaves and refuses a stale save", async () => {
    const cookie = await signedInAs("writer@site.example", "editor");
    const { id, version } = await newPost(cookie);
    const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", body: { version, title: "Slow mornings", slug: "slow-mornings", body_json: plain("Hello"), tags: ["Life", "Notes"] }, cookie });
    expect(saved.status).toBe(200);
    const { version: next } = await json<{ version: number }>(saved);
    expect(next).toBe(version + 1);
    const stale = await call(`/ctrl/api/entries/${id}`, { method: "PUT", body: { version, title: "Other" }, cookie });
    expect(stale.status).toBe(409);
    const read = await json<{ entry: { title: string; public_path: string }; tags: string[] }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
    expect(read.entry).toMatchObject({ title: "Slow mornings", public_path: "/slow-mornings" });
    expect(read.tags).toEqual(["Life", "Notes"]);
    const audit = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'entry_saved' AND target = ?").bind(id).first<{ n: number }>();
    expect(audit?.n).toBe(1);
  });

  it("refuses an address another entry, a section or the site uses, and frees an old one", async () => {
    const cookie = await signedInAs("paths@site.example", "editor");
    const first = await newPost(cookie);
    const second = await newPost(cookie);
    expect((await call(`/ctrl/api/entries/${first.id}`, { method: "PUT", body: { version: first.version, slug: "taken-name" }, cookie })).status).toBe(200);
    const clash = await call(`/ctrl/api/entries/${second.id}`, { method: "PUT", body: { version: second.version, slug: "taken-name" }, cookie });
    expect(clash.status).toBe(409);
    expect(await json<{ suggestion: string }>(clash)).toMatchObject({ suggestion: "taken-name-2" });
    expect((await call(`/ctrl/api/entries/${second.id}`, { method: "PUT", body: { version: second.version, slug: "blog" }, cookie })).status).toBe(409);
    expect((await call(`/ctrl/api/entries/${second.id}`, { method: "PUT", body: { version: second.version, slug: "media" }, cookie })).status).toBe(409);
    // The first entry moves away; its old address becomes free.
    expect((await call(`/ctrl/api/entries/${first.id}`, { method: "PUT", body: { version: first.version + 1, slug: "new-name" }, cookie })).status).toBe(200);
    expect((await call(`/ctrl/api/entries/${second.id}`, { method: "PUT", body: { version: second.version, slug: "taken-name" }, cookie })).status).toBe(200);
  });

  it("keeps authors to their own posts and the fields they may set", async () => {
    const editor = await signedInAs("ed@site.example", "editor");
    const author = await signedInAs("au@site.example", "author");
    const editorsPost = await newPost(editor);
    expect((await call(`/ctrl/api/entries/${editorsPost.id}`, { cookie: author })).status).toBe(403);
    expect((await call("/ctrl/api/entries", { body: { type: "page" }, cookie: author })).status).toBe(403);
    const own = await newPost(author);
    await call(`/ctrl/api/entries/${own.id}`, { method: "PUT", body: { version: own.version, pinned: true, title: "Mine" }, cookie: author });
    const row = await env.DB.prepare("SELECT pinned, title FROM entries WHERE id = ?").bind(own.id).first<{ pinned: number; title: string }>();
    expect(row).toEqual({ pinned: 0, title: "Mine" });
    const list = await json<{ entries: { id: string }[] }>(await call("/ctrl/api/entries?type=post", { cookie: author }));
    expect(list.entries.map((entry) => entry.id)).toEqual([own.id]);
  });

  it("keeps the last 50 revisions and restores one", async () => {
    const cookie = await signedInAs("revs@site.example", "owner");
    const post = await newPost(cookie);
    const id = post.id;
    const revisionCount = async () => (await json<{ revisionCount: number }>(await call(`/ctrl/api/entries/${id}`, { cookie }))).revisionCount;
    const countBefore = await revisionCount();
    let version = post.version;
    for (let save = 0; save < KEEP.revisionsPerEntry + 3; save++) {
      const response = await call(`/ctrl/api/entries/${id}`, { method: "PUT", body: { version, title: `Title ${save}` }, cookie });
      version = (await json<{ version: number }>(response)).version;
      if (save === 0) expect(await revisionCount()).toBe(countBefore + 1);
    }
    expect(await revisionCount()).toBe(KEEP.revisionsPerEntry);
    const { revisions } = await json<{ revisions: { id: string; version: number }[] }>(await call(`/ctrl/api/entries/${id}/revisions`, { cookie }));
    expect(revisions).toHaveLength(KEEP.revisionsPerEntry);
    const target = revisions.find((revision) => revision.version === version - 5)!;
    const restored = await call(`/ctrl/api/entries/${id}/revisions/${target.id}/restore`, { body: { version }, cookie });
    expect(restored.status).toBe(200);
    const { entry } = await json<{ entry: { title: string } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
    expect(entry.title).toBe(`Title ${KEEP.revisionsPerEntry + 3 - 1 - 5}`);
  });

  it("deletes a draft and frees its address", async () => {
    const cookie = await signedInAs("deleter@site.example", "editor");
    const post = await newPost(cookie);
    await call(`/ctrl/api/entries/${post.id}`, { method: "PUT", body: { version: post.version, slug: "short-lived" }, cookie });
    expect((await call(`/ctrl/api/entries/${post.id}`, { method: "DELETE", cookie })).status).toBe(200);
    expect(await env.DB.prepare("SELECT 1 FROM path_owners WHERE path = '/short-lived'").first()).toBeNull();
  });

  it("lists with an allowed page size, each row's version and a project's icon address", async () => {
    const cookie = await signedInAs("lister@site.example", "editor");
    const project = await newPost(cookie, "project");
    const { media } = await json<{ media: { id: string; url: string } }>(await call("/ctrl/api/media?filename=icon.png&place=projects", { raw: png(256, 256), cookie }));
    await call(`/ctrl/api/entries/${project.id}`, { method: "PUT", body: { version: project.version, title: "Lantern", fields: { iconMediaId: media.id, group: "Apps" } }, cookie });
    const listed = await json<{ entries: { id: string; version: number; icon_url: string | null }[]; pageSize: number }>(await call("/ctrl/api/entries?type=project&perPage=10", { cookie }));
    expect(listed.pageSize).toBe(10);
    expect(listed.entries.find((entry) => entry.id === project.id)).toMatchObject({ version: project.version + 1, icon_url: media.url });
    const refused = await call(`/ctrl/api/entries/${project.id}`, { method: "PUT", body: { version: project.version + 1, fields: { links: [{ label: "Site", url: "javascript:alert(1)" }] } }, cookie });
    expect(refused.status).toBe(400);
    expect(await json<{ field: string }>(refused)).toMatchObject({ field: "links" });
    // A size the admin does not offer falls back to the default.
    expect((await json<{ pageSize: number }>(await call("/ctrl/api/entries?type=project&perPage=7", { cookie }))).pageSize).toBe(20);
  });
});

describe("media library", () => {
  it("uploads, serves with its own type, refuses SVG and keeps files in use", async () => {
    const cookie = await signedInAs("media@site.example", "editor");
    const uploaded = await call("/ctrl/api/media?filename=Flags%20At%20Dawn.PNG&place=library", { raw: png(2400, 1600), cookie });
    expect(uploaded.status).toBe(201);
    const { media } = await json<{ media: { id: string; url: string; mime: string; width: number } }>(uploaded);
    expect(media).toMatchObject({ mime: "image/png", width: 2400 });
    expect(media.url).toMatch(/^\/media\/library\/\d{4}-\d{2}\/flags-at-dawn-[0-9a-f]{32}\.png$/);

    const served = await call(media.url);
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("image/png");
    expect(served.headers.get("Cache-Control")).toContain("immutable");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
    await served.arrayBuffer();

    expect((await call("/ctrl/api/media?filename=x.svg", { raw: new TextEncoder().encode("<svg></svg>"), cookie })).status).toBe(400);

    const variant = await call(`/ctrl/api/media/${media.id}/variants/1200`, { raw: webp(1200, 800), cookie });
    expect(await json<{ variants: number[] }>(variant)).toEqual({ variants: [1200] });
    expect((await call(`/ctrl/api/media/${media.id}/variants/600`, { raw: webp(1200, 800), cookie })).status).toBe(400);

    const post = await newPost(cookie);
    await call(`/ctrl/api/entries/${post.id}`, { method: "PUT", body: { version: post.version, cover_media_id: media.id }, cookie });
    expect((await call(`/ctrl/api/media/${media.id}`, { method: "DELETE", cookie })).status).toBe(409);
    await call(`/ctrl/api/entries/${post.id}`, { method: "PUT", body: { version: post.version + 1, cover_media_id: null }, cookie });
    expect((await call(`/ctrl/api/media/${media.id}`, { method: "DELETE", cookie })).status).toBe(200);
  });

  it("lets an author delete only their own uploads", async () => {
    const editor = await signedInAs("media-ed@site.example", "editor");
    const author = await signedInAs("media-au@site.example", "author");
    const { media } = await json<{ media: { id: string } }>(await call("/ctrl/api/media?filename=a.gif", { raw: GIF_1X1, cookie: editor }));
    expect((await call(`/ctrl/api/media/${media.id}`, { method: "DELETE", cookie: author })).status).toBe(403);
  });

  it("keeps alt text someone else has changed when a save that failed is tried again", async () => {
    const cookie = await signedInAs("alt-retry@site.example", "editor");
    const { media } = await json<{ media: { id: string } }>(await call("/ctrl/api/media?filename=retry.png&place=library", { raw: png(64, 64), cookie }));
    const put = async (body: object) => (await call(`/ctrl/api/media/${media.id}`, { method: "PUT", body, cookie })).status;
    const stored = async () => (await env.DB.prepare("SELECT alt, (SELECT COUNT(*) FROM audit_log WHERE action = 'media_alt_updated' AND target = ?1) AS logged FROM media WHERE id = ?1").bind(media.id).first())!;
    expect(await put({ alt: "Theirs" })).toBe(200);
    expect(await put({ alt: "Mine", was: ["", "Mine"] })).toBe(409);
    expect(await stored()).toEqual({ alt: "Theirs", logged: 1 });
    expect(await put({ alt: "Mine", was: ["Theirs", "Mine"] })).toBe(200);
    // Stored the first time after all, with only the answer lost.
    expect(await put({ alt: "Mine", was: ["Theirs", "Mine"] })).toBe(200);
    expect(await stored()).toEqual({ alt: "Mine", logged: 2 });
    for (const was of ["Mine", Array(11).fill("Mine"), [1]]) expect(await put({ alt: "Other", was })).toBe(400);
  });

  it("counts uploaded files against the hourly limit, and not the sized copies of a picture", async () => {
    const email = "uploads-a-lot@site.example";
    const uploader = await signedInAs(email, "editor");
    const { media } = await json<{ media: { id: string } }>(await call("/ctrl/api/media?filename=wide.png&place=library", { raw: png(2400, 1600), cookie: uploader }));
    for (let file = 1; file < RATE_LIMITS.upload.limit; file++) await rateLimit(env, "upload", [{ email }]);
    expect((await call("/ctrl/api/media?filename=more.png&place=library", { raw: png(64, 64), cookie: uploader })).status).toBe(429);
    expect((await call(`/ctrl/api/media/${media.id}/variants/1200`, { raw: webp(1200, 800), cookie: uploader })).status).toBe(200);
  });

  it("filters images without alt text and reports library totals", async () => {
    const cookie = await signedInAs("alt@site.example", "editor");
    const upload = async (name: string) => (await json<{ media: { id: string } }>(await call(`/ctrl/api/media?filename=${name}&place=library`, { raw: png(64, 64), cookie }))).media.id;
    const described = await upload("described.png");
    const bare = await upload("bare.png");
    await call(`/ctrl/api/media/${described}`, { method: "PUT", body: { alt: "A lamp on a desk" }, cookie });
    type Listing = { media: { id: string }[]; total: number; library: { files: number; bytes: number; missingAlt: number } };
    const all = await json<Listing>(await call("/ctrl/api/media", { cookie }));
    const missing = await json<Listing>(await call("/ctrl/api/media?missingAlt=1", { cookie }));
    expect(missing.media.map((item) => item.id)).toContain(bare);
    expect(missing.media.map((item) => item.id)).not.toContain(described);
    expect(missing.library).toEqual(all.library);
    expect(all.library.missingAlt).toBe(missing.total);
    expect(all.library.bytes).toBeGreaterThan(0);
  });
});

describe("settings and appearance", () => {
  it("saves a valid group and refuses bad values", async () => {
    const cookie = await signedInAs("settings@site.example", "owner");
    const { settings } = await json<{ settings: { general: Record<string, unknown> } }>(await call("/ctrl/api/settings", { cookie }));
    const ok = await call("/ctrl/api/settings/general", { method: "PUT", body: { ...settings.general, title: "Field notes", timeZone: "Asia/Kolkata" }, cookie });
    expect(ok.status).toBe(200);
    expect((await call("/ctrl/api/settings/general", { method: "PUT", body: { ...settings.general, timeZone: "Mars/Olympus" }, cookie })).status).toBe(400);
    expect((await call("/ctrl/api/settings/general", { method: "PUT", body: { ...settings.general, social: { github: "javascript:alert(1)" } }, cookie })).status).toBe(400);
  });

  it("keeps what someone else saved when an older tab saves other fields, and refuses the same field", async () => {
    const cookie = await signedInAs("stale-tab@site.example", "owner");
    const read = async () => (await json<{ settings: { general: { tagline: string; title: string } } }>(await call("/ctrl/api/settings", { cookie }))).settings.general;
    const put = (body: Record<string, unknown>) => call("/ctrl/api/settings/general", { method: "PUT", body, cookie });
    const shown = await read();
    expect((await put({ tagline: "Newer words", was: { tagline: shown.tagline } })).status).toBe(200);
    expect((await put({ title: "Older tab", was: { title: shown.title } })).status).toBe(200);
    expect(await read()).toMatchObject({ title: "Older tab", tagline: "Newer words" });
    const refused = await put({ tagline: "Lost words", was: { tagline: shown.tagline } });
    expect(refused.status).toBe(409);
    expect((await json<{ message: string }>(refused)).message).toContain("Someone else changed these settings");
    expect((await read()).tagline).toBe("Newer words");
  });

  it("refuses a menu or section saved from a tab older than the stored one", async () => {
    const cookie = await signedInAs("stale-menus@site.example", "owner");
    const menu = (label: string) => [{ label, url: "/about", children: [] }];
    const put = (items: unknown, was?: unknown) => call("/ctrl/api/menus/footer", { method: "PUT", body: { items, ...(was ? { was: { items: was } } : {}) }, cookie });
    expect((await put(menu("One"))).status).toBe(200);
    expect((await put(menu("Two"), menu("One"))).status).toBe(200);
    expect((await put(menu("Three"), menu("One"))).status).toBe(409);
    const { settings } = await json<{ settings: { reading: { sections: { path: string; perPage: number }[] } } }>(await call("/ctrl/api/settings", { cookie }));
    const { path, perPage } = settings.reading.sections[0]!;
    const layout = (value: number) => call("/ctrl/api/appearance/layouts", { method: "PUT", body: { sections: [{ path, perPage: value, was: { perPage } }] }, cookie });
    expect((await layout(perPage + 1)).status).toBe(200);
    expect((await layout(perPage + 2)).status).toBe(409);
  });

  it("stores no upload whose session ended while the file was arriving", async () => {
    const cookie = await signedInAs("slow-upload@site.example", "author");
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM media").first<{ n: number }>();
    const held = exports.default.fetch(`${env.SITE_ORIGIN}/ctrl/api/media?name=late.png`, { method: "POST", headers: { Cookie: cookie, Origin: env.SITE_ORIGIN, "Content-Type": "application/octet-stream", "CF-Connecting-IP": "2001:db8:eeee:1::1" }, body: readable });
    const writer = writable.getWriter();
    const file = png(4, 4);
    await writer.write(file.slice(0, 10));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await call("/ctrl/api/auth/logout", { cookie, body: {} })).status).toBe(200);
    await writer.write(file.slice(10));
    await writer.close();
    expect((await held).status).toBe(401);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM media").first()).toEqual(before);
  });

  it("stores no upload that finishes after maintenance started", async () => {
    const cookie = await signedInAs("upload-restore@site.example", "owner");
    const maintenance = async (on: boolean) => expect((await call("/ctrl/api/maintenance", { method: "PUT", body: { on }, cookie })).status).toBe(200);
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const held = exports.default.fetch(`${env.SITE_ORIGIN}/ctrl/api/media?name=late.png`, { method: "POST", headers: { Cookie: cookie, Origin: env.SITE_ORIGIN, "Content-Type": "application/octet-stream", "CF-Connecting-IP": "2001:db8:eeee:2::1" }, body: readable });
    const writer = writable.getWriter();
    await writer.write(png(4, 4).slice(0, 10));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await maintenance(true);
    try {
      await writer.write(png(4, 4).slice(10));
      await writer.close();
      expect((await held).status).toBe(503);
    } finally {
      await maintenance(false);
    }
  });

  it("keeps editors out of Settings but lets them change menus", async () => {
    const cookie = await signedInAs("menus@site.example", "editor");
    expect((await call("/ctrl/api/settings", { cookie })).status).toBe(403);
    const saved = await call("/ctrl/api/menus/header", { method: "PUT", body: { items: [{ label: "About", url: "/about", children: [{ label: "Now", url: "/now" }] }] }, cookie });
    expect(saved.status).toBe(200);
    expect((await call("/ctrl/api/menus/header", { method: "PUT", body: { items: [{ label: "Bad", url: "javascript:alert(1)" }] }, cookie })).status).toBe(400);
  });
});
