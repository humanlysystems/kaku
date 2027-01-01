// The gallery block (EditorGallery mockup) and the contents list (PublishContents and
// MinimalPostContents mockups): what the server stores, which files a gallery uses, and what the
// render layer hands the theme.

import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GALLERY_LIMITS } from "../src/config";
import { bodyText, checkedBody, readBody } from "../src/content/body";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import { randomId } from "../src/lib/crypto";
import { headingId, renderStoredBody } from "../src/render/body";
import type { BuildInput } from "../src/render/input";
import { renderSite } from "../src/render/site";
import type { PublishedEntry } from "../src/render/types";
import { themeFor } from "../themes/index";
import { type BodyNode, heading, paragraph, stored } from "./body";
import { call, signedInAs } from "./helpers";

const image = (src: string, alt = "", caption = "") => ({ src, alt, caption });
const gallery = (images: unknown[], layout: string = "grid"): BodyNode => ({ type: "gallery", attrs: { layout, images } }) as unknown as BodyNode;
const drawn = (...blocks: BodyNode[]) => renderStoredBody(stored(...blocks), (src) => (src === "/media/a.jpg" ? { url: src, alt: "From Media", width: 1600, height: 1200, srcset: "/media/a.jpg.w600.webp 600w", mime: "image/jpeg" } : null));

describe("gallery schema", () => {
  it("accepts each layout with photos from Media", () => {
    for (const layout of ["grid", "columns", "feature"]) expect(() => checkedBody(stored(gallery([image("/media/a.jpg", "A", "One")], layout)))).not.toThrow();
  });

  it("refuses an unknown layout, an empty gallery, too many photos and photos from elsewhere", () => {
    const refused = [
      gallery([image("/media/a.jpg")], "carousel"),
      gallery([]),
      gallery(Array.from({ length: GALLERY_LIMITS.images + 1 }, (_, index) => image(`/media/${index}.jpg`))),
      gallery([image("https://example.com/a.jpg")]),
      gallery([image("/media/../secret")]),
      gallery([image("/media/a.jpg", "x".repeat(GALLERY_LIMITS.altChars + 1))]),
      gallery([image("/media/a.jpg", "", "x".repeat(GALLERY_LIMITS.captionChars + 1))]),
      gallery([{ ...image("/media/a.jpg"), onclick: "x" }]),
    ];
    for (const body of refused) expect(() => checkedBody(stored(body))).toThrow();
  });

  it("counts captions and descriptions as the body's text", () => {
    expect(bodyText(readBody(checkedBody(stored(gallery([image("/media/a.jpg", "A harbour", "Early fog")])))))).toContain("Early fog");
  });

  it("is refused by the server when it does not fit", async () => {
    const cookie = await signedInAs("gallery-refused@site.example", "author");
    const { id } = (await (await call("/ctrl/api/entries", { body: { type: "post" }, cookie })).json()) as { id: string };
    const { entry } = (await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number } };
    const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: entry.version, title: "Fog", body_json: stored(gallery([image("javascript:alert(1)")])) } });
    expect(saved.status).toBe(400);
  });

  it("counts its photos as uses of their files, as an image block does", async () => {
    const cookie = await signedInAs("gallery-uses@site.example", "author");
    const mediaId = randomId();
    await env.DB.prepare("INSERT INTO media (id, r2_key, filename, mime, bytes, sha256, uploaded_by, uploaded_at) VALUES (?, ?, 'a.jpg', 'image/jpeg', 1, 'x', 'u', ?)").bind(mediaId, `media/library/2026-12/${mediaId}.jpg`, new Date().toISOString()).run();
    const { id } = (await (await call("/ctrl/api/entries", { body: { type: "post" }, cookie })).json()) as { id: string };
    const { entry } = (await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number } };
    const body = stored(gallery([image(`/media/library/2026-12/${mediaId}.jpg`, "Fog")]));
    const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: entry.version, title: "Fog", body_json: body } });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const uses = await env.DB.prepare("SELECT COUNT(*) AS n FROM media_refs WHERE media_id = ? AND ref_id = ?").bind(mediaId, id).first<{ n: number }>();
    expect(uses?.n).toBe(1);
  });
});

describe("drawing a gallery", () => {
  it("writes stable classes, the loading frame, srcset and each caption", () => {
    const html = String(drawn(gallery([image("/media/a.jpg", "", "Early fog"), image("/media/b.jpg", "Harbour")], "feature")).html);
    expect(html).toContain('<div class="gallery gallery-feature" data-count="2">');
    expect(html).toContain('<figure class="gallery-item"><span class="shot"><img src="/media/a.jpg" alt="From Media" width="1600" height="1200" srcset="/media/a.jpg.w600.webp 600w" sizes="');
    expect(html).toContain('loading="lazy" decoding="async"></span><figcaption>Early fog</figcaption></figure>');
    expect(html).toContain('<img src="/media/b.jpg" alt="Harbour" loading="lazy" decoding="async"></span></figure>');
  });

  it("makes a post of only a gallery a photo post", () => expect(drawn(gallery([image("/media/a.jpg")])).onlyPhotos).toBe(true));
});

describe("heading ids and the contents list", () => {
  it("builds unique, safe ids from the heading text", () => {
    const taken = new Set<string>();
    expect([headingId("Getting there", taken), headingId("Getting there", taken), headingId("<script>", taken), headingId("!!!", taken)]).toEqual(["getting-there", "getting-there-2", "script", "untitled"]);
  });

  it("lists the h2 headings only", () => {
    const { contents } = drawn(heading("Getting there"), heading("By train", 3), paragraph("Text."), heading("Where to stay"));
    expect(contents).toEqual([{ id: "getting-there", text: "Getting there" }, { id: "where-to-stay", text: "Where to stay" }]);
  });

  it("refuses a contents switch that is not true or false", async () => {
    const cookie = await signedInAs("contents-field@site.example", "author");
    const { id } = (await (await call("/ctrl/api/entries", { body: { type: "post" }, cookie })).json()) as { id: string };
    const { entry } = (await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number } };
    const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: entry.version, title: "Trip", fields: { contents: "yes" } } });
    expect(saved.status).toBe(400);
  });
});

describe("contents list in render data", () => {
  afterEach(() => vi.restoreAllMocks());

  const threeHeadings = stored(heading("One"), heading("Two"), heading("Three"));
  const publication = (entryId: string, overrides: Partial<BuildInput["entries"][number]>): BuildInput["entries"][number] => ({
    publicationId: `pub-${entryId}`, entryId, type: "post", path: `/${entryId}`, section: "/blog", title: entryId, subtitle: "", body_json: threeHeadings, excerpt: "", cover_media_id: null, seo_title: "", seo_description: "", preview_title: "", preview_description: "", fields_json: "{}", pinned: 0, menu_order: 0, tags: [], category: null, author: "Owner", published_at: "2026-03-01T09:00:00.000Z", updated_at: "2026-03-01T09:00:00.000Z",
    ...overrides,
  });
  const input = (): BuildInput => ({
    appliedSeq: 1, builtAt: "2026-12-21T00:00:00.000Z", origin: "https://example.com", adminPath: "/ctrl",
    settings: { general: DEFAULT_SETTINGS.general, reading: DEFAULT_SETTINGS.reading, seo: DEFAULT_SETTINGS.seo, appearance: DEFAULT_SETTINGS.appearance },
    menus: { header: [], footer: [] },
    entries: [
      publication("three", {}),
      publication("two", { body_json: stored(heading("One"), heading("Two")) }),
      publication("off", { fields_json: JSON.stringify({ contents: false }) }),
      publication("page", { type: "page", section: null }),
    ],
    media: {}, redirects: [],
  });

  it("gives a post with 3 or more headings its list, unless the post turns it off", async () => {
    const spy = vi.spyOn(await themeFor("minimal"), "entry");
    await renderSite(input(), async () => null);
    const contents = new Map(spy.mock.calls.map(([, entry]) => [(entry as PublishedEntry).path, (entry as PublishedEntry).contents]));
    expect(contents.get("/three")?.map((item) => item.id)).toEqual(["one", "two", "three"]);
    expect(contents.get("/two")).toEqual([]);
    expect(contents.get("/off")).toEqual([]);
    expect(contents.get("/page")).toEqual([]);
  });
});
