import { env, exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import { assetLoader, readBuildInput, readStoredInput } from "../src/publisher/build";
import { type LivePointer, POINTER_KEY } from "../src/publisher/pointer";
import { buildInputKey, versionListKey } from "../src/publisher/version";
import { THEME_NAMES } from "../src/db/settings";
import { renderEntryPreview, renderSite } from "../src/render/site";
import { manifestFor } from "../themes/manifests";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

const live = async () => (await env.MEDIA.get(POINTER_KEY))!.json<LivePointer>();

async function matchesStatic() {
  const id = (await live()).versionId!;
  const frozen = (await readStoredInput(env, id))!;
  const expected = await renderSite({ ...await readBuildInput(env), builtAt: frozen.builtAt, videosChangedAt: frozen.videosChangedAt }, assetLoader(env));
  for (const [path, file] of expected.files) {
    if (!file.contentType.startsWith("text/html") || path === "/search") continue;
    const response = await call(path);
    expect(response.status, path).toBe(200);
    expect(await response.text(), path).toBe(file.body);
  }
  expect(await (await call("/no-such-page")).text()).toEqual(expected.notFound.body);
}

it("shares immutable content across cold theme switches and renders deep routes like a clean build", async () => {
  const cookie = await signedInAs("hybrid@example.com", "owner");
  for (let i = 0; i < 13; i++) await publishEntry(cookie, "post", "sample-" + i, { tags: ["Coffee"] });
  await settleSite();
  const root = (await live()).contentId;
  for (const theme of ["journal", "night", "minimal"] as const) {
    const { defaultMode, accents, fonts } = manifestFor(theme);
    const response = await call("/ctrl/api/appearance", { cookie, method: "PUT", body: { theme, mode: defaultMode, accent: accents[0], headingFont: fonts.heading[0], bodyFont: fonts.body[0] } });
    expect(response.status).toBe(200);
    await settleSite();
    const pointer = await live();
    expect(pointer.contentId).toBe(root);
    expect(pointer.onDemand).toBe(true);
    for (const key of [buildInputKey(pointer.versionId!), versionListKey(pointer.versionId!)]) {
      const data = await (await env.MEDIA.get(key))!.json();
      expect(data).toMatchObject({ contentId: root });
      expect(JSON.stringify(data)).not.toContain("sample-12");
    }
    const unchanged = await call("/ctrl/api/appearance", { cookie, method: "PUT", body: { theme, mode: defaultMode, accent: accents[0], headingFont: fonts.heading[0], bodyFont: fonts.body[0] } });
    expect(await unchanged.json()).toMatchObject({ live: true, job: null });
    expect((await live()).versionId).toBe(pointer.versionId);
    await matchesStatic();
    const path = "/sample-12";
    const head = await call(path, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const etag = head.headers.get("ETag");
    expect(etag).toBeTruthy();
    const headers = { Accept: "text/html", "If-None-Match": etag! };
    expect((await exports.default.fetch(env.SITE_ORIGIN + path, { headers })).status).toBe(304);
    const writer = await exports.default.fetch(env.SITE_ORIGIN + path, { headers: { ...headers, Cookie: cookie } });
    expect(writer.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await writer.text()).toContain("?view=site");
    expect(await (await call(path)).text()).not.toContain("kaku-writing");
    expect((await call("/absent")).status).toBe(404);
    expect(await (await call("/search?q=sample")).text()).toContain('href="/sample-12"');
    expect(await (await call("/search?q=watermelon")).text()).toContain("No results");
    expect(await (await call("/search")).text()).not.toContain("watermelon");
  }
  await publishEntry(cookie, "post", "next");
  await settleSite();
  expect((await live()).contentId).toBe(root);
  expect((await call("/next")).status).toBe(200);
  await matchesStatic();
}, 60_000);

it("renders an editable body and keeps markers out of the ordinary preview in all bundled themes", async () => {
  const cookie = await signedInAs("writers@example.com", "owner");
  await publishEntry(cookie, "post", "writer-test");
  await publishEntry(cookie, "page", "about-test");
  await settleSite();
  const input = await readBuildInput(env);
  for (const theme of THEME_NAMES) {
    const { defaultMode, accents, fonts } = manifestFor(theme);
    input.settings.appearance = { ...input.settings.appearance, theme, mode: defaultMode, accent: accents[0]!, headingFont: fonts.heading[0]!, bodyFont: fonts.body[0]! };
    for (const entry of input.entries) {
      const preview = (writing: boolean) => renderEntryPreview(input, entry, "/preview", assetLoader(env), [], writing);
      expect((await preview(true)).body, theme + " " + entry.type).toContain("data-writing-body");
      expect((await preview(false)).body).not.toContain("KakuTitleSlot");
    }
  }
}, 30_000);

it("rebuilds archive windows when posts per page changes", async () => {
  const cookie = await signedInAs("archives@example.com", "owner");
  for (let i = 0; i < 4; i++) await publishEntry(cookie, "post", "archive-" + i);
  await settleSite();
  const put = (body: object) => call("/ctrl/api/appearance", { cookie, method: "PUT", body });
  const theme = "journal";
  const { defaultMode, accents, fonts } = manifestFor(theme);
  await put({ theme, mode: defaultMode, accent: accents[0], headingFont: fonts.heading[0], bodyFont: fonts.body[0] });
  const input = await readBuildInput(env);
  const root = (await live()).contentId;
  const result = await put({ ...input.settings.appearance, sections: [{ ...input.settings.reading.sections[0], perPage: 2 }] });
  expect(result.status).toBe(200);
  await settleSite();
  expect((await live()).contentId).not.toBe(root);
  expect((await call("/blog/page/2")).status).toBe(200);
  await matchesStatic();
});
