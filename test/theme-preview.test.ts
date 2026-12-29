// The theme preview at <admin>/theme-preview/:theme/<site path>: a published page drawn by any theme,
// for owners and editors only, framed by the admin and nothing else, with links kept in the preview.

import { describe, expect, it } from "vitest";
import { keepLinksInPreview, themePreviewTarget } from "../src/admin/preview";
import { call, settleSite, signedInAs } from "./helpers";
import { plain as plainBody } from "./body";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

async function publishPost(cookie: string, title: string, slug: string): Promise<void> {
  const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
  const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
  const saved = await json<{ version: number }>(await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: entry.version, title, slug, body_json: plainBody("Words for the theme preview.") } }));
  expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie, body: { version: saved.version } })).status).toBe(200);
}

/** The text of every stylesheet the page links under the preview's address. */
async function stylesheetsOf(page: string, cookie: string): Promise<string> {
  const links = [...page.matchAll(/href="(\/ctrl\/preview-styles\/[a-z0-9-]+\/[a-f0-9]{20}\.css)"/g)].map((match) => match[1]!);
  expect(links).toHaveLength(2);
  const sheets = await Promise.all(links.map(async (link) => {
    const sheet = await call(link, { cookie });
    expect(sheet.status).toBe(200);
    return sheet.text();
  }));
  return sheets.join("\n");
}

describe("theme preview", () => {
  it("draws a published page in another theme without changing the site", async () => {
    const cookie = await signedInAs("theme-preview-owner@example.com", "owner");
    await publishPost(cookie, "Theme preview walk", "theme-preview-walk");
    await settleSite();
    const before = (await json<{ settings: { appearance: { theme: string } } }>(await call("/ctrl/api/settings", { cookie }))).settings.appearance.theme;

    const preview = await call("/ctrl/theme-preview/satori/theme-preview-walk", { cookie });
    expect(preview.status).toBe(200);
    expect(preview.headers.get("Cache-Control")).toBe("no-store");
    expect(preview.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(preview.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'self'");
    const page = await preview.text();
    expect(page).toContain("Theme preview walk");
    expect(page).toContain('name="robots" content="noindex');
    // The admin frames it sandboxed: no scripts, not even structured data blocks.
    expect(page).not.toContain("<script");
    expect(await stylesheetsOf(page, cookie)).toContain("Courier Prime");
    // Its colours can be seen on the comment form, and the form cannot send.
    expect(page).toContain('class="form-button"');
    expect(page).not.toContain("cf-turnstile");
    expect(preview.headers.get("Content-Security-Policy")).toContain("form-action 'none'");
    // The home link stays in the preview, in the same theme.
    expect(page).toContain('href="/ctrl/theme-preview/satori"');
    expect(page).not.toMatch(/<a\b[^>]*\shref="\/theme-preview-walk"/);

    const home = await call("/ctrl/theme-preview/iki", { cookie });
    expect(home.status).toBe(200);
    expect(await stylesheetsOf(await home.text(), cookie)).toContain("Bodoni Moda");

    const listed = await json<{ pages: { label: string; path: string }[] }>(await call("/ctrl/api/appearance/preview-pages", { cookie }));
    expect(listed.pages[0]).toEqual({ label: "Home", path: "/" });
    expect(listed.pages).toContainEqual({ label: "Theme preview walk", path: "/theme-preview-walk", newestPost: true });

    // Nothing was saved: the site keeps its theme.
    expect((await json<{ settings: { appearance: { theme: string } } }>(await call("/ctrl/api/settings", { cookie }))).settings.appearance.theme).toBe(before);
  });

  it("answers an address the site does not have with the theme's not-found page", async () => {
    const cookie = await signedInAs("theme-preview-missing@example.com", "owner");
    const missing = await call("/ctrl/theme-preview/night/no-such-page", { cookie });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'self'");
    // An unknown theme is no preview address: the admin answers it like any other admin address.
    expect((await call("/ctrl/theme-preview/unknown-theme", { cookie })).headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });

  it("lets editors preview and refuses authors and visitors", async () => {
    expect((await call("/ctrl/theme-preview/ma", { cookie: await signedInAs("theme-preview-editor@example.com", "editor") })).status).toBe(200);
    expect((await call("/ctrl/theme-preview/ma", { cookie: await signedInAs("theme-preview-author@example.com", "author") })).status).toBe(403);
    expect((await call("/ctrl/theme-preview/ma")).status).toBe(401);
    expect((await call("/ctrl/api/appearance/preview-pages", { cookie: await signedInAs("theme-preview-author-2@example.com", "author") })).status).toBe(403);
  });
});

describe("theme preview addresses", () => {
  it("reads the theme and the site address", () => {
    expect(themePreviewTarget("/ctrl/theme-preview/satori", "/ctrl")).toEqual({ theme: "satori", sitePath: "/" });
    expect(themePreviewTarget("/ctrl/theme-preview/ma/journal/page/2/", "/ctrl")).toEqual({ theme: "ma", sitePath: "/journal/page/2" });
    const id = "0123456789abcdef0123456789abcdef";
    expect(themePreviewTarget(`/ctrl/theme-preview/ma@${id}.12/journal`, "/ctrl")).toEqual({ theme: "ma", draft: { id, revision: 12 }, sitePath: "/journal" });
    for (const broken of ["ma@", `ma@${id}`, `ma@${id}.0`, `ma@${id}.x`, "ma@short.1", `other@${id}.1`]) expect(themePreviewTarget(`/ctrl/theme-preview/${broken}`, "/ctrl")).toBeNull();
    expect(themePreviewTarget("/ctrl/theme-preview/other/journal", "/ctrl")).toBeNull();
    expect(themePreviewTarget("/ctrl/preview/abc", "/ctrl")).toBeNull();
  });

  it("keeps page links in the preview and leaves files, media, the admin and other sites alone", () => {
    const page = '<a href="/">Home</a><a class="x" href="/journal?page=2#top">J</a><a href="/feed.xml">Feed</a><a href="/media/a.jpg">M</a><a href="/ctrl">Admin</a><a href="//other.example/">O</a><a href="https://other.example/">O</a><link rel="stylesheet" href="/ctrl/preview-styles/x.css">';
    const kept = keepLinksInPreview(page, "/ctrl", { theme: "night" });
    expect(kept).toContain('<a href="/ctrl/theme-preview/night">Home</a>');
    expect(kept).toContain('<a class="x" href="/ctrl/theme-preview/night/journal?page=2#top">J</a>');
    for (const left of ['href="/feed.xml"', 'href="/media/a.jpg"', '<a href="/ctrl">', 'href="//other.example/"', 'href="https://other.example/"', 'href="/ctrl/preview-styles/x.css"']) expect(kept).toContain(left);
  });
});
