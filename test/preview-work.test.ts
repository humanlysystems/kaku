// What a preview reads and draws: the page asked for and the entries on it, never the text of the whole site.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { assetLoader, readBuildInput, readPreviewInput, readStyleInput } from "../src/publisher/build";
import type { BuildInput } from "../src/render/input";
import { drawPreview, previewStylesheets, renderEntryPreview, renderPagePreview, renderSite } from "../src/render/site";
import { heading, paragraph, photo, stored } from "./body";
import { addUser } from "./helpers";

const POSTS = 30;
const STYLES = "/styles/";
const at = (n: number) => new Date(Date.UTC(2026, 0, 1) - n * 86_400_000).toISOString();

/** Published entries as Publish stores them, with every kind of page a site has. */
async function seed(): Promise<void> {
  const writer = await addUser("preview-work@site.example", "author");
  const base = { subtitle: "", excerpt: "", cover_media_id: null, seo_title: "", seo_description: "", preview_title: "", preview_description: "", pinned: 0, menu_order: 0, tags: [], category: null, author: "Writer", author_id: writer };
  const posts = Array.from({ length: POSTS }, (_, n) => ({ id: `work-post-${n}`, type: "post", path: `/work-post-${n}`, section: "/blog", title: `Post ${n}`, body: stored(heading("One"), paragraph(`Words of post ${n}.`)), fields: {}, tags: n % 3 ? ["Harbour"] : [] }));
  const others = [
    { id: "work-photos", type: "post", path: "/work-photos", section: "/blog", title: "Photos", body: stored(photo("/media/library/work.jpg", "A boat")), fields: { format: "photo" }, tags: [] },
    { id: "work-note", type: "note", path: "/notes/work-note", section: null, title: "", body: stored(paragraph("A note about the tide.")), fields: {}, tags: [] },
    { id: "work-page", type: "page", path: "/work-page", section: null, title: "Page", body: stored(paragraph("Words of the page.")), fields: {}, tags: [] },
    { id: "work-project", type: "project", path: "/work-project", section: null, title: "Project", body: stored(paragraph("Words of the project.")), fields: { status: "active", ownPage: true }, tags: [] },
  ];
  await env.DB.batch(
    [...posts, ...others].flatMap(({ id, type, path, section, title, body, fields, tags }, n) => {
      const data = { ...base, entryId: id, type, path, section, title, body_json: body, fields_json: JSON.stringify(fields), tags, published_at: at(n), updated_at: at(n) };
      return [
        env.DB.prepare("INSERT INTO entries (id, type, public_path, slug, status, title, body_json, fields_json, save_id, created_by, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, 'published', ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, type, path, id, title, body, data.fields_json, id, writer, at(n), at(n), writer),
        env.DB.prepare("INSERT INTO entry_publications (id, entry_id, data_json, published_at, published_by) VALUES (?, ?, ?, ?, ?)").bind(`publication-${id}`, id, JSON.stringify(data), at(n), writer),
        env.DB.prepare("INSERT INTO published_state (key, value_json, op_seq) VALUES (?, ?, 0)").bind(`entry:${id}`, JSON.stringify(`publication-${id}`)),
      ];
    }),
  );
  await env.DB.prepare("INSERT INTO media (id, r2_key, filename, mime, bytes, width, height, alt, sha256, uploaded_by, uploaded_at) VALUES ('work-media', 'media/library/work.jpg', 'work.jpg', 'image/jpeg', 1, 1600, 1000, 'A boat', 'work', ?, ?)").bind(writer, at(0)).run();
  await env.DB.prepare("INSERT INTO comments (id, entry_id, name, body, status, ip_hash, created_at) VALUES ('work-comment', 'work-post-3', 'Reader', 'A comment on post three.', 'approved', 'hash', ?)").bind(at(0)).run();
}

const withSettings = (input: BuildInput, theme: BuildInput["settings"]["appearance"]["theme"], builtAt: string): BuildInput => ({ ...input, builtAt, uploadedThemeScripts: [], settings: { ...input.settings, appearance: { ...input.settings.appearance, theme }, privacy: { ...input.settings.privacy!, policy: true } } });

describe("what a preview reads", () => {
  beforeAll(seed);

  it.each(["minimal", "night", "arcana"] as const)("draws every page of the site in %s as a preview of the whole input does", async (theme) => {
    const whole = withSettings(await readBuildInput(env), theme, at(0));
    const { files } = await renderSite(whole, assetLoader(env));
    const paths = [...files].filter(([, file]) => file.contentType.startsWith("text/html")).map(([path]) => path);
    for (const path of ["/", "/blog", "/work-post-3", "/work-photos", "/notes", "/notes/work-note", "/work-page", "/work-project", "/tag/harbour", "/privacy", "/search"]) expect(paths).toContain(path);
    for (const path of [...paths, "/no-such-page"]) {
      const source = await readPreviewInput(env);
      const light = await drawPreview(source, (input) => renderPagePreview(withSettings(input, theme, at(0)), path, STYLES, assetLoader(env)));
      expect(light, path).toEqual(await renderPagePreview(whole, path, STYLES, assetLoader(env)));
      expect(light.found).toBe(path !== "/no-such-page");
    }
  });

  it("reads the text of the entry shown, and of nothing else on the site", async () => {
    const source = await readPreviewInput(env);
    const { body } = await drawPreview(source, (input) => renderPagePreview(withSettings(input, "minimal", at(0)), "/work-post-3", STYLES, assetLoader(env)));
    expect(body).toContain("Words of post 3.");
    expect(body).toContain("A comment on post three.");
    // The post before and the post after are linked by their titles; a photo post among them needs its picture.
    expect(source.textsRead()).toBeLessThanOrEqual(5);
  });

  it("draws a draft with its own words and the comments of its published copy", async () => {
    const whole = withSettings(await readBuildInput(env), "minimal", at(0));
    const working = { ...whole.entries.find((entry) => entry.entryId === "work-post-3")!, publicationId: "preview:work-post-3", body_json: stored(paragraph("Words nobody has published.")) };
    const source = await readPreviewInput(env, "work-post-3");
    const light = await drawPreview(source, (input) => renderEntryPreview(withSettings(input, "minimal", at(0)), working, STYLES, assetLoader(env)));
    expect(light).toEqual(await renderEntryPreview(whole, working, STYLES, assetLoader(env)));
    expect(light.body).toContain("Words nobody has published.");
    expect(light.body).toContain("A comment on post three.");
  });

  it("makes the stylesheets without reading an entry", async () => {
    const whole = await readBuildInput(env);
    const styles = await readStyleInput(env);
    expect(Object.keys(styles).sort()).toEqual(["fonts", "settings"]);
    expect(await previewStylesheets({ ...styles, uploadedThemeScripts: [] }, STYLES, assetLoader(env))).toEqual(await previewStylesheets({ ...whole, uploadedThemeScripts: [] }, STYLES, assetLoader(env)));
  });
});
