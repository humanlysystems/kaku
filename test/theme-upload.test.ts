/// <reference types="vite/client" />
// Uploading a theme (docs/design.md, "Uploading a theme"; ThemeUpload* and ThemeUploadedDetail
// mockups): the zip reader's limits and refusals, the check, and the owner-only API that installs,
// uses, rolls back and deletes uploaded themes, with the site drawn by the uploaded templates.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { THEME_UPLOAD_LIMITS } from "../src/config";
import { unzip, type UnzipLimits } from "../src/lib/unzip";
import { checkThemeZip, uncheckedTheme } from "../src/theme-upload/check";
import { fileForSource, parseUploadedThemeKey } from "../src/theme-upload/keys";
import { loaderKeyForSource } from "../src/theme-upload/load";
import { call, holdPublisher, settleSite, signedInAs } from "./helpers";
import { buildZip, type ZipEntryInput } from "./zip-builder";
import { woff2 } from "./woff2";

const minimalText = import.meta.glob("../themes/minimal/**/*.{html,json,css,txt}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** A WOFF2 stub the font check accepts: the signature and a header whose length field matches. */

/** Minimal's folder as a theme called `name`, with `changes` laid over it, wrapped in one top folder as zipping a folder does. */
function themeEntries(name: string, changes: Record<string, string | Uint8Array | null> = {}, version = "1.0.0"): ZipEntryInput[] {
  const files = new Map<string, string | Uint8Array>();
  for (const [path, text] of Object.entries(minimalText)) files.set(path.replace("../themes/minimal/", ""), text);
  const manifest = JSON.parse(files.get("theme.json") as string) as Record<string, unknown>;
  files.set("theme.json", JSON.stringify({ ...manifest, name, version, author: "Sam Lee", modes: ["light"], defaultMode: "light" }));
  for (const font of ["400", "500", "600"]) files.set(`assets/fonts/ibm-plex-sans-latin-${font}-normal.woff2`, woff2());
  for (const [path, content] of Object.entries(changes)) (content === null ? files.delete(path) : files.set(path, content));
  return [...files].map(([path, data]) => ({ name: `field-notes/${path}`, data }));
}

const LIMITS: UnzipLimits = { archiveBytes: 1024 * 1024, files: 10, unpackedBytes: 64 * 1024, ratio: 100, allowedExtensions: new Set(["txt", "png"]) };

describe("a check that stops on an error in Kaku", () => {
  it("is a refused theme naming the zip, with every check not run and nothing to store", () => {
    const { check, bundle } = uncheckedTheme(new Uint8Array(12), "my-theme.zip");
    expect([check.passed, bundle]).toEqual([false, null]);
    expect(check.problems).toEqual([{ file: "my-theme.zip", line: null, reason: expect.stringContaining("This theme could not be checked") }]);
    expect(check.rows.length).toBeGreaterThan(0);
    expect(check.rows.every((row) => row.state === "skipped")).toBe(true);
  });
});

describe("the zip reader", () => {
  it("unpacks stored and deflated files", async () => {
    const result = await unzip(await buildZip([{ name: "a.txt", data: "hello" }, { name: "b/c.txt", data: "world", deflate: false }]), LIMITS);
    expect(result.problems).toEqual([]);
    expect(new TextDecoder().decode(result.files.get("b/c.txt")?.bytes)).toBe("world");
    expect(result.unpackedBytes).toBe(10);
  });

  it("refuses escaping, absolute, hidden and backslashed paths, links and duplicate names", async () => {
    const zip = await buildZip([
      { name: "../up.txt", data: "x" },
      { name: "/root.txt", data: "x" },
      { name: "C:/drive.txt", data: "x" },
      { name: "a/./b.txt", data: "x" },
      { name: ".hidden.txt", data: "x" },
      { name: "__MACOSX/.x.txt", data: "x" },
      { name: "back\\slash.txt", data: "x" },
      { name: "link.txt", data: "/etc/passwd", unixMode: 0o120777 },
      { name: "Same.txt", data: "x" },
      { name: "same.txt", data: "y" },
    ]);
    const result = await unzip(zip, LIMITS);
    expect([...result.files.keys()]).toEqual(["Same.txt"]);
    expect(result.problems.map((problem) => problem.kind)).toEqual(["path", "path", "path", "path", "path", "path", "path", "path", "duplicate"]);
  });

  it("refuses file types outside the list, SVG included", async () => {
    const result = await unzip(await buildZip([{ name: "logo.svg", data: "<svg onload=alert(1)>" }, { name: "noext", data: "x" }]), LIMITS);
    expect(result.files.size).toBe(0);
    expect(result.problems.map((problem) => [problem.kind, problem.reason])).toEqual([["type", ".svg files are not allowed."], ["type", "has no file extension, so its type is not allowed."]]);
  });

  it("stops at the archive size, the file count and the declared unpacked size before inflating anything", async () => {
    expect((await unzip(new Uint8Array(LIMITS.archiveBytes + 1), LIMITS)).problems[0]?.kind).toBe("size");
    const many = await buildZip(Array.from({ length: 11 }, (_, index) => ({ name: `${index}.txt`, data: "x" })));
    expect((await unzip(many, LIMITS)).problems).toEqual([{ kind: "count", path: null, reason: "The zip file holds more than 10 files." }]);
    const big = await buildZip([{ name: "a.txt", data: "x", declaredSize: LIMITS.unpackedBytes + 1, deflate: false }]);
    expect((await unzip(big, LIMITS)).problems[0]?.kind).toBe("unpacked");
  });

  it("refuses a file over 100 times its packed size, and one that inflates past what its header claims", async () => {
    const zeros = new Uint8Array(60 * 1024);
    const honest = await unzip(await buildZip([{ name: "bomb.txt", data: zeros }]), LIMITS);
    expect(honest.problems.map((problem) => problem.kind)).toEqual(["ratio"]);
    const lying = await unzip(await buildZip([{ name: "bomb.txt", data: zeros, declaredSize: 10 }]), LIMITS);
    expect(lying.files.size).toBe(0);
    expect(lying.problems[0]?.reason).toBe("unpacks to more than its header says.");
  });

  it("reports a damaged archive instead of throwing", async () => {
    expect((await unzip(new TextEncoder().encode("not a zip at all"), LIMITS)).problems[0]?.kind).toBe("format");
  });
});

describe("the theme check", () => {
  it("passes Minimal's folder under a new name, with a warning for its missing dark mode", async () => {
    const { check, bundle } = await checkThemeZip(await buildZip(themeEntries("Field Notes")), "field-notes.zip");
    expect(check.problems).toEqual([]);
    expect(check.passed).toBe(true);
    expect(bundle?.manifest.name).toBe("Field Notes");
    expect(check.rows.map((row) => [row.label, row.state])).toEqual([["Size", "passed"], ["Number of files", "passed"], ["File types", "passed"], ["Paths", "passed"], ["Required templates", "passed"], ["Placeholders", "passed"], ["theme.json", "passed"]]);
    expect(check.warnings).toEqual([{ file: "theme.json", text: "No dark mode. Style shows Light only while Field Notes is the theme." }]);
  });

  it("lists every problem with its file and line, as the failed check shows them", async () => {
    const entries = themeEntries("Harbour", {
      "templates/post.html": "<article>\n{{auther}}\n</article>",
      "templates/not-found.html": null,
      "assets/contact.php": "<?php ?>",
      "assets/images/logo.png": "not a picture",
    });
    const { check, bundle } = await checkThemeZip(await buildZip(entries), "harbour.zip");
    expect(bundle).toBeNull();
    expect(check.problems).toContainEqual({ file: "field-notes/assets/contact.php", line: null, reason: ".php files are not allowed." });
    expect(check.problems).toContainEqual({ file: "assets/images/logo.png", line: null, reason: "is not a PNG file, whatever its name says." });
    const rows = Object.fromEntries(check.rows.map((row) => [row.key, row]));
    expect(rows.types).toMatchObject({ state: "failed", detail: "2 file types are not allowed" });
    // The template reader reports the missing template before it checks placeholders.
    expect(rows.templates).toMatchObject({ state: "failed", detail: "1 of 5 is missing" });
    const placeholder = await checkThemeZip(await buildZip(themeEntries("Harbour", { "templates/post.html": "<article>\n{{entry.titel}}\n</article>" })), "harbour.zip");
    expect(placeholder.check.problems).toEqual([{ file: "templates/post.html", line: 2, reason: 'Unknown placeholder "entry.titel". Did you mean "entry.title"?' }]);
  });

  it("checks a partial that no template places, and refuses one that fails", async () => {
    const { check } = await checkThemeZip(await buildZip(themeEntries("Harbour", { "templates/partials/unused.html": "<p>{{nothing.here}}</p>" })), "harbour.zip");
    expect(check.passed).toBe(false);
    expect(check.problems[0]).toMatchObject({ file: "templates/partials/unused.html", line: 1 });
  });

  it("shares one step and problem limit across every template check of an upload", async () => {
    const chain = Object.fromEntries(Array.from({ length: 7 }, (_, level) => [`templates/partials/h${level}.html`, level === 6 ? "{{zzzzzz}}{{yyyyyy}}" : `{{> h${level + 1}}}`.repeat(5)]));
    const unplaced = Object.fromEntries(Array.from({ length: 400 }, (_, index) => [`templates/partials/u${index}.html`, "{{> h0}}"]));
    const started = Date.now();
    const { check } = await checkThemeZip(await buildZip(themeEntries("Harbour", { ...chain, ...unplaced })), "harbour.zip");
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(check.passed).toBe(false);
    expect(check.problems.length).toBeLessThanOrEqual(201);
    expect(check.problems.some((problem) => problem.reason.includes("place partials fewer times"))).toBe(true);
  });

  it("refuses a stylesheet that loads a file from outside the theme", async () => {
    const { check } = await checkThemeZip(await buildZip(themeEntries("Harbour", { "assets/extra.css": "body { background: url(https://tracker.example/x.png); }" })), "harbour.zip");
    expect(check.passed).toBe(false);
    expect(check.rows.find((row) => row.key === "paths")?.state).toBe("failed");
  });

  it("lists the theme's scripts as warnings", async () => {
    const { check } = await checkThemeZip(await buildZip(themeEntries("Harbour", { "assets/scripts/menu.js": "document.body.dataset.menu = 'on';" })), "harbour.zip");
    expect(check.passed).toBe(true);
    expect(check.scripts).toEqual([{ path: "scripts/menu.js", bytes: 34 }]);
    expect(check.warnings[0]?.file).toBe("assets/scripts/menu.js");
  });
});

describe("theme file addresses", () => {
  const themeId = "a".repeat(32);
  const versionId = "b".repeat(32);
  it("serves only pictures, fonts and the screenshot, and loads bundles and scripts only for builds", () => {
    expect(fileForSource(`/_kaku/uploaded-themes/${themeId}/${versionId}/assets/fonts/Body.woff2`)?.path).toBe("assets/fonts/Body.woff2");
    expect(fileForSource(`/_kaku/uploaded-themes/${themeId}/${versionId}/bundle.json`)).toBeNull();
    expect(fileForSource(`/_kaku/uploaded-themes/${themeId}/${versionId}/theme.zip`)).toBeNull();
    expect(fileForSource(`/_kaku/uploaded-themes/${themeId}/${versionId}/assets/../theme.zip`)).toBeNull();
    expect(loaderKeyForSource(`/_kaku/uploaded-themes/${themeId}/${versionId}/bundle.json`)).toBe(`themes/${themeId}/${versionId}/bundle.json`);
    expect(loaderKeyForSource(`/_kaku/uploaded-themes/${themeId}/${versionId}/assets/scripts/menu.js`)).toBe(`themes/${themeId}/${versionId}/files/assets/scripts/menu.js`);
  });
});

const checkZip = async (cookie: string, zip: Uint8Array, filename = "field-notes.zip") => call(`/ctrl/api/appearance/themes/check?filename=${encodeURIComponent(filename)}`, { method: "POST", cookie, raw: zip, contentType: "application/zip" });

interface CheckBody {
  check: { passed: boolean };
  version: { id: string; key: string; version: string } | null;
  newVersionOf: { id: string; name: string; version: string } | null;
}

interface ThemesBody {
  themes: { id: string; name: string; scriptsEnabled: boolean; current: { id: string; key: string; version: string }; versions: { id: string; version: string }[] }[];
}

async function uploadAndInstall(cookie: string, name: string, version = "1.0.0", changes: Record<string, string | Uint8Array | null> = {}): Promise<{ check: CheckBody; themes: ThemesBody }> {
  const response = await checkZip(cookie, await buildZip(themeEntries(name, changes, version)));
  expect(response.status).toBe(200);
  const check = (await response.json()) as CheckBody;
  expect(check.check.passed).toBe(true);
  const installed = await call(`/ctrl/api/appearance/themes/versions/${check.version!.id}/install`, { method: "POST", cookie });
  expect(installed.status).toBe(200);
  return { check, themes: (await installed.json()) as ThemesBody };
}

const ageSignIn = (email: string) => env.DB.prepare("UPDATE sessions SET authenticated_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(new Date(Date.now() - 3600_000).toISOString(), email).run();

async function useTheme(cookie: string, key: string): Promise<Response> {
  const { appearance } = (await (await call("/ctrl/api/appearance", { cookie })).json()) as { appearance: Record<string, unknown> };
  return call("/ctrl/api/appearance", { method: "PUT", cookie, body: { ...appearance, theme: key, mode: "light" } });
}

describe("uploading themes through the API", () => {
  it("is for owners with a sign-in in the last 10 minutes", async () => {
    const editor = await signedInAs("theme-editor@site.example", "editor");
    expect((await call("/ctrl/api/appearance/themes/upload-ready", { method: "POST", cookie: editor })).status).toBe(403);
    expect((await checkZip(editor, await buildZip(themeEntries("Editor Theme")))).status).toBe(403);
    expect((await call("/ctrl/api/appearance/themes", { cookie: editor })).status).toBe(200);
    const owner = await signedInAs("theme-stale@site.example", "owner");
    await ageSignIn("theme-stale@site.example");
    const stale = await call("/ctrl/api/appearance/themes/upload-ready", { method: "POST", cookie: owner });
    expect(stale.status).toBe(403);
    expect(((await stale.json()) as { error: string }).error).toBe("recent_sign_in");
  });

  it("refuses a zip over 10 MB while it streams in, and keeps nothing from a zip that fails the check", async () => {
    const owner = await signedInAs("theme-size@site.example", "owner");
    expect((await checkZip(owner, new Uint8Array(THEME_UPLOAD_LIMITS.zipBytes + 1))).status).toBe(400);
    const failed = (await (await checkZip(owner, await buildZip(themeEntries("Broken", { "templates/home.html": null })))).json()) as CheckBody;
    expect(failed.check.passed).toBe(false);
    expect(failed.version).toBeNull();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM uploaded_theme_versions WHERE name = 'Broken'").first("n")).toBe(0);
  });

  it("installs a theme, draws the site with its templates, and serves its fonts", async () => {
    const owner = await signedInAs("theme-install@site.example", "owner");
    const { themes, check } = await uploadAndInstall(owner, "Lantern", "1.0.0", { "templates/not-found.html": "<p class=\"lantern-404\">Lantern has no page here.</p>" });
    const theme = themes.themes.find((item) => item.name === "Lantern")!;
    expect(theme.current.key).toBe(check.version!.key);
    expect(theme.scriptsEnabled).toBe(false);
    expect((await useTheme(owner, theme.current.key)).status).toBe(200);
    await settleSite();
    const missing = await call("/no-such-page-here");
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain("Lantern has no page here.");
    const ref = parseUploadedThemeKey(theme.current.key)!;
    const font = await call(`/_kaku/uploaded-themes/${ref.themeId}/${ref.versionId}/assets/fonts/ibm-plex-sans-latin-400-normal.woff2`);
    expect(font.status).toBe(200);
    expect(font.headers.get("Content-Type")).toBe("font/woff2");
    expect((await call(`/_kaku/uploaded-themes/${ref.themeId}/${ref.versionId}/bundle.json`)).status).toBe(404);
    // A theme in use cannot be deleted.
    expect((await call(`/ctrl/api/appearance/themes/${theme.id}`, { method: "DELETE", cookie: owner })).status).toBe(409);
    expect((await useTheme(owner, "minimal")).status).toBe(200);
    await settleSite();
  });

  it("draws the options a theme declares, keeps them per theme, and drops a value a new version no longer has", { timeout: 30_000 }, async () => {
    const owner = await signedInAs("theme-options@site.example", "owner");
    const withOptions = (options: object[], version: string): Record<string, string> => ({
      "theme.json": JSON.stringify({ ...(JSON.parse(minimalText["../themes/minimal/theme.json"]!) as object), name: "Optional", version, author: "Sam Lee", modes: ["light"], defaultMode: "light", options }),
      "templates/not-found.html": '<p class="tone-{{options.tone}}">{{#if options.stamp}}Stamped{{else}}Plain{{/if}}</p>',
    });
    const stamp = { name: "stamp", label: "Stamp", values: [false, true] };
    const { themes } = await uploadAndInstall(owner, "Optional", "1.0.0", withOptions([stamp, { name: "tone", label: "Tone", values: ["warm", "cool", "deep-blue"] }], "1.0.0"));
    const { id, current } = themes.themes.find((item) => item.name === "Optional")!;
    const stored = async () => ((await (await call("/ctrl/api/appearance", { cookie: owner })).json()) as { appearance: Record<string, unknown> }).appearance;
    const save = async (themeOptions: unknown) => call("/ctrl/api/appearance", { method: "PUT", cookie: owner, body: { ...(await stored()), themeOptions } });
    const missing = async () => (await settleSite(), (await call("/no-options-here")).text());

    expect((await useTheme(owner, current.key)).status).toBe(200);
    expect(await missing()).toContain('<p class="tone-warm">Plain</p>');

    // What a preview shows is what a save publishes.
    const draft = "0123456789abcdef0123456789abcdef";
    const saved = (await (await call("/ctrl/api/appearance", { cookie: owner })).json()) as { sections: object[]; menus: object };
    const kept = await call(`/ctrl/api/appearance/preview/${draft}`, { method: "PUT", cookie: owner, body: { appearance: { ...(await stored()), themeOptions: { stamp: true } }, sections: saved.sections, menus: saved.menus } });
    expect(kept.status, await kept.clone().text()).toBe(200);
    const { revision } = (await kept.json()) as { revision: number };
    expect(await (await call(`/ctrl/theme-preview/${current.key}@${draft}.${revision}/no-options-here`, { cookie: owner })).text()).toContain('<p class="tone-warm">Stamped</p>');
    expect(await missing()).toContain("Plain");

    expect((await save({ stamp: true, tone: "deep-blue" })).status).toBe(200);
    expect(await missing()).toContain('<p class="tone-deep-blue">Stamped</p>');

    for (const [wrong, message] of [[{ tone: "green" }, "Tone takes warm, cool, deep-blue."], [{ stamp: "yes" }, "Stamp takes false, true."], [{ size: 3 }, "Optional has no option called size."]] as const) {
      const refused = await save(wrong);
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { message: string }).message).toBe(message);
    }

    // Another theme has none of them, and coming back finds them again.
    expect((await useTheme(owner, "minimal")).status).toBe(400);
    expect((await call("/ctrl/api/appearance", { method: "PUT", cookie: owner, body: { ...(await stored()), theme: "minimal", mode: "light", themeOptions: null } })).status).toBe(200);
    expect(await stored()).not.toHaveProperty("themeOptions");
    const choices = ((await (await call("/ctrl/api/appearance", { cookie: owner })).json()) as { themeChoices: Record<string, { themeOptions?: object }> }).themeChoices;
    expect(Object.values(choices).map((one) => one.themeOptions)).toContainEqual({ stamp: true, tone: "deep-blue" });
    expect((await call("/ctrl/api/appearance", { method: "PUT", cookie: owner, body: { ...(await stored()), theme: current.key, themeOptions: { stamp: true, tone: "deep-blue" } } })).status).toBe(200);

    const next = await uploadAndInstall(owner, "Optional", "1.1.0", withOptions([stamp, { name: "tone", label: "Tone", values: ["cool", "warm"] }], "1.1.0"));
    expect((await stored()).theme).toBe(next.themes.themes.find((item) => item.id === id)!.current.key);
    expect(await stored()).toMatchObject({ themeOptions: { stamp: true } });
    expect(await missing()).toContain('<p class="tone-cool">Stamped</p>');

    expect((await call("/ctrl/api/appearance", { method: "PUT", cookie: owner, body: { ...(await stored()), theme: "minimal", mode: "light", themeOptions: null } })).status).toBe(200);
    await settleSite();
  });

  it("adds a zip with the same name as a new version, rolls back, and deletes every version", { timeout: 30_000 }, async () => {
    const owner = await signedInAs("theme-versions@site.example", "owner");
    const first = await uploadAndInstall(owner, "Tidewater", "1.0.0");
    const firstTheme = first.themes.themes.find((item) => item.name === "Tidewater")!;
    expect((await call(`/ctrl/api/appearance/themes/${firstTheme.id}/scripts`, { method: "PUT", cookie: owner, body: { enabled: true, versionId: firstTheme.current.id } })).status).toBe(200);
    const second = await checkZip(owner, await buildZip(themeEntries("Tidewater", {}, "1.1.0")));
    const secondBody = (await second.json()) as CheckBody;
    expect(secondBody.newVersionOf).toMatchObject({ name: "Tidewater", version: "1.0.0" });
    const installed = (await (await call(`/ctrl/api/appearance/themes/versions/${secondBody.version!.id}/install`, { method: "POST", cookie: owner })).json()) as ThemesBody;
    const theme = installed.themes.find((item) => item.name === "Tidewater")!;
    expect(theme.current.version).toBe("1.1.0");
    // Scripts turned on for 1.0.0 are off again for 1.1.0, whose scripts are new code.
    expect(theme.scriptsEnabled).toBe(false);
    expect(theme.versions.map((version) => version.version)).toEqual(["1.1.0", "1.0.0"]);
    // The same version twice is refused.
    const again = (await (await checkZip(owner, await buildZip(themeEntries("Tidewater", {}, "1.1.0")))).json()) as CheckBody;
    expect((await call(`/ctrl/api/appearance/themes/versions/${again.version!.id}/install`, { method: "POST", cookie: owner })).status).toBe(409);
    // Using the theme, then rolling back, moves the appearance setting to the older version. A run the
    // publish queue starts while Tidewater is in use builds a site version with it, which rightly keeps
    // that version's files, so no run may start until Tidewater is deleted.
    const releasePublisher = await holdPublisher();
    expect((await useTheme(owner, theme.current.key)).status).toBe(200);
    const firstVersion = first.themes.themes.find((item) => item.name === "Tidewater")!.current;
    expect((await call(`/ctrl/api/appearance/themes/${theme.id}/rollback`, { cookie: owner, body: { versionId: firstVersion.id } })).status).toBe(200);
    const { appearance } = (await (await call("/ctrl/api/appearance", { cookie: owner })).json()) as { appearance: { theme: string } };
    expect(appearance.theme).toBe(firstVersion.key);
    // An older version is not offered as a choice once it is not current.
    expect((await useTheme(owner, theme.current.key)).status).toBe(400);
    expect((await useTheme(owner, "minimal")).status).toBe(200);
    expect((await call(`/ctrl/api/appearance/themes/${theme.id}`, { method: "DELETE", cookie: owner })).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM uploaded_theme_versions WHERE theme_id = ?").bind(theme.id).first("n")).toBe(0);
    // The version never installed goes at once; the installed versions wait for the Publisher's clean-up.
    const left = (await env.MEDIA.list({ prefix: `themes/${theme.id}/` })).objects.map((object) => object.key);
    expect(left.filter((key) => key.includes(`/${again.version!.id}/`))).toEqual([]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM removed_theme_versions WHERE theme_id = ?").bind(theme.id).first("n")).toBe(2);
    // No site version was built with Tidewater, so the next run's clean-up removes the rest.
    await releasePublisher();
    await settleSite();
    expect((await env.MEDIA.list({ prefix: `themes/${theme.id}/` })).objects).toEqual([]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM removed_theme_versions WHERE theme_id = ?").bind(theme.id).first("n")).toBe(0);
  });

  it("keeps a deleted theme's files while a kept site version uses them, and leaves the list at once", { timeout: 30_000 }, async () => {
    const owner = await signedInAs("theme-retained@site.example", "owner");
    const { themes } = await uploadAndInstall(owner, "Keepsake");
    const theme = themes.themes.find((item) => item.name === "Keepsake")!;
    expect((await useTheme(owner, theme.current.key)).status).toBe(200);
    await settleSite();
    const withKeepsake = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<string>("id");
    expect((await useTheme(owner, "minimal")).status).toBe(200);
    await settleSite();
    const deleted = await call(`/ctrl/api/appearance/themes/${theme.id}`, { method: "DELETE", cookie: owner });
    expect(((await deleted.json()) as ThemesBody).themes.map((item) => item.name)).not.toContain("Keepsake");
    // Another run: the site version built with Keepsake is still kept, so Make live can go back to it.
    const { appearance } = (await (await call("/ctrl/api/appearance", { cookie: owner })).json()) as { appearance: Record<string, unknown> };
    expect((await call("/ctrl/api/appearance", { method: "PUT", cookie: owner, body: { ...appearance, mode: "dark" } })).status).toBe(200);
    await settleSite();
    const ref = parseUploadedThemeKey(theme.current.key)!;
    expect(await env.MEDIA.head(`themes/${ref.themeId}/${ref.versionId}/bundle.json`)).not.toBeNull();
    expect(await env.MEDIA.head(`themes/${ref.themeId}/${ref.versionId}/theme.zip`)).not.toBeNull();
    expect(await env.DB.prepare("SELECT 1 AS kept FROM removed_theme_versions WHERE id = ?").bind(ref.versionId).first("kept")).toBe(1);

    // Make live puts the theme back in My themes, so the next appearance save keeps it.
    expect((await call(`/ctrl/api/site-versions/${withKeepsake}/make-live`, { cookie: owner, body: {} })).status).toBe(202);
    await settleSite();
    const back = ((await (await call("/ctrl/api/appearance/themes", { cookie: owner })).json()) as ThemesBody).themes.find((item) => item.id === theme.id);
    expect(back).toMatchObject({ name: "Keepsake", scriptsEnabled: false, current: { key: theme.current.key, version: theme.current.version } });
    const restored = (await (await call("/ctrl/api/appearance", { cookie: owner })).json()) as { appearance: Record<string, unknown> };
    expect(restored.appearance.theme).toBe(theme.current.key);
    expect((await call("/ctrl/api/appearance", { method: "PUT", cookie: owner, body: { ...restored.appearance, footerText: "After the restore" } })).status).toBe(200);
    await settleSite();
    expect(await env.DB.prepare("SELECT theme FROM site_versions WHERE status = 'live'").first("theme")).toBe(theme.current.key);
    expect((await call(`/ctrl/api/appearance/themes/versions/${ref.versionId}/download`, { cookie: owner })).status).toBe(200);
    expect((await useTheme(owner, "minimal")).status).toBe(200);
  });

  it("keeps an uploaded theme's scripts out of its bundle until the owner turns them on", async () => {
    const { loadUploadedTheme } = await import("../src/theme-upload/load");
    const { assetLoader } = await import("../src/publisher/build");
    const owner = await signedInAs("theme-scripts@site.example", "owner");
    const { themes } = await uploadAndInstall(owner, "Signal", "1.0.0", { "assets/scripts/menu.js": "document.body.dataset.menu = 'on';" });
    const theme = themes.themes.find((item) => item.name === "Signal")!;
    const load = assetLoader(env);
    const off = await loadUploadedTheme(theme.current.key, load, []);
    expect(off?.scripts ?? []).toEqual([]);
    // A script that is off is not copied into the site version either.
    expect(Object.keys(off?.assets ?? {})).not.toContain("scripts/menu.js");
    const on = await loadUploadedTheme(theme.current.key, load, [theme.id]);
    expect(on?.scripts).toEqual(["scripts/menu.js"]);
    expect(Object.keys(on?.assets ?? {})).toContain("scripts/menu.js");
    const switched = (await (await call(`/ctrl/api/appearance/themes/${theme.id}/scripts`, { method: "PUT", cookie: owner, body: { enabled: true, versionId: theme.current.id } })).json()) as ThemesBody;
    expect(switched.themes.find((item) => item.id === theme.id)?.scriptsEnabled).toBe(true);
    const { readBuildInput } = await import("../src/publisher/build");
    expect((await readBuildInput(env)).uploadedThemeScripts).toContain(theme.id);
  });

  it("turns scripts on only for the version the owner was shown", async () => {
    const owner = await signedInAs("theme-scripts-race@site.example", "owner");
    const first = await uploadAndInstall(owner, "Beacon", "1.0.0", { "assets/scripts/menu.js": "1;" });
    const shown = first.themes.themes.find((item) => item.name === "Beacon")!;
    // A newer version lands while the owner still has 1.0.0 on screen.
    const second = await uploadAndInstall(owner, "Beacon", "1.1.0", { "assets/scripts/menu.js": "2;" });
    const current = second.themes.themes.find((item) => item.name === "Beacon")!;
    const auditRows = () => env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'theme_scripts_on' AND target = ?").bind(shown.id).first("n");
    const stale = await call(`/ctrl/api/appearance/themes/${shown.id}/scripts`, { method: "PUT", cookie: owner, body: { enabled: true, versionId: shown.current.id } });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { message: string }).message).toBe("This theme changed. Reload to see its current version.");
    expect(await env.DB.prepare("SELECT scripts_enabled FROM uploaded_themes WHERE id = ?").bind(shown.id).first("scripts_enabled")).toBe(0);
    expect(await auditRows()).toBe(0);
    expect((await call(`/ctrl/api/appearance/themes/${shown.id}/scripts`, { method: "PUT", cookie: owner, body: { enabled: true } })).status).toBe(400);
    expect((await call(`/ctrl/api/appearance/themes/${shown.id}/scripts`, { method: "PUT", cookie: owner, body: { enabled: true, versionId: current.current.id } })).status).toBe(200);
    expect(await auditRows()).toBe(1);
  });
});

describe("a failed or returning theme check", () => {
  it("checks every template that is present when one is missing, and keeps the theme's name and scripts", async () => {
    const entries = themeEntries("Driftwood", { "templates/home.html": null, "templates/post.html": "<article>\n{{entry.titel}}\n</article>", "assets/scripts/menu.js": "document.body.dataset.menu = 'on';" });
    const { check } = await checkThemeZip(await buildZip(entries), "driftwood.zip");
    expect(check.passed).toBe(false);
    expect(check.problems).toContainEqual({ file: "templates/post.html", line: 2, reason: 'Unknown placeholder "entry.titel". Did you mean "entry.title"?' });
    const rows = Object.fromEntries(check.rows.map((row) => [row.key, row]));
    expect(rows.templates).toMatchObject({ state: "failed", detail: "1 of 5 is missing" });
    expect(rows.placeholders).toMatchObject({ state: "failed", detail: "1 problem in 1 template" });
    expect(check.manifest?.name).toBe("Driftwood");
    expect(check.scripts).toEqual([{ path: "scripts/menu.js", bytes: 34 }]);
    expect(check.warnings.map((warning) => warning.file)).toContain("assets/scripts/menu.js");
  });

  it("shows the placeholder check as not run when theme.json cannot be read, and still lists missing templates", async () => {
    const { check } = await checkThemeZip(await buildZip(themeEntries("Driftwood", { "theme.json": "{ not json", "templates/list.html": null })), "driftwood.zip");
    const rows = Object.fromEntries(check.rows.map((row) => [row.key, row]));
    expect(rows.placeholders).toMatchObject({ state: "skipped", detail: "Not run: theme.json could not be read" });
    expect(rows.templates).toMatchObject({ state: "failed", detail: "1 of 5 is missing" });
    expect(check.manifest).toBeNull();
  });

  it("warns that a script shares the admin's address and could act for a signed-in owner", async () => {
    const { check } = await checkThemeZip(await buildZip(themeEntries("Driftwood", { "assets/scripts/menu.js": "1;" })), "driftwood.zip");
    expect(check.warnings[0]?.text).toContain("shares its address with the admin, so it could act for a signed-in owner");
  });

  it("gives the check back for a version waiting to be installed, so returning to the upload screen offers Install", async () => {
    const owner = await signedInAs("theme-return@site.example", "owner");
    const checked = (await (await checkZip(owner, await buildZip(themeEntries("Returning")), "returning-theme.zip")).json()) as CheckBody;
    const again = await call(`/ctrl/api/appearance/themes/versions/${checked.version!.id}/check`, { cookie: owner });
    expect(again.status).toBe(200);
    const body = (await again.json()) as CheckBody & { zipName: string };
    expect(body).toMatchObject({ zipName: "returning-theme.zip", version: { id: checked.version!.id }, check: { passed: true, manifest: { name: "Returning" } } });
    expect((await call(`/ctrl/api/appearance/themes/versions/${checked.version!.id}/install`, { method: "POST", cookie: owner })).status).toBe(200);
    expect((await call(`/ctrl/api/appearance/themes/versions/${checked.version!.id}/check`, { cookie: owner })).status).toBe(404);
    const editor = await signedInAs("theme-return-editor@site.example", "editor");
    expect((await call(`/ctrl/api/appearance/themes/versions/${checked.version!.id}/check`, { cookie: editor })).status).toBe(403);
  });
});

describe("theme files left behind", () => {
  const listed = async () => (await env.MEDIA.list({ prefix: "themes/" })).objects.map((object) => object.key).sort();

  it("are deleted when an R2 write fails part way through storing a version", async () => {
    const { storeCheckedVersion } = await import("../src/theme-upload/store");
    const zip = await buildZip(themeEntries("Half Stored"));
    const checked = await checkThemeZip(zip, "half.zip");
    const before = await listed();
    let puts = 0;
    const failSecondPut = (target: R2Bucket) => (...args: Parameters<R2Bucket["put"]>) => (++puts === 2 ? Promise.reject(new Error("R2 refused the write")) : target.put(...args));
    const media = new Proxy(env.MEDIA, { get: (target, property) => (property === "put" ? failSecondPut(target) : (Reflect.get(target, property) as (...args: unknown[]) => unknown).bind(target)) });
    await expect(storeCheckedVersion({ ...env, MEDIA: media }, { ...checked, bundle: checked.bundle! }, zip, "half.zip", "user")).rejects.toThrow("R2 refused the write");
    expect(await listed()).toEqual(before);
  });

  it("are swept daily when no version row names them, and only once they are a day old", async () => {
    const { removeOrphanThemeFiles } = await import("../src/theme-upload/store");
    const owner = await signedInAs("theme-orphans@site.example", "owner");
    const checked = (await (await checkZip(owner, await buildZip(themeEntries("Still Here")))).json()) as CheckBody;
    const orphan = `themes/${"c".repeat(32)}/${"d".repeat(32)}/bundle.json`;
    await env.MEDIA.put(orphan, "{}");
    expect(await removeOrphanThemeFiles(env, Date.now() - 86_400_000)).toBe(0);
    expect(await removeOrphanThemeFiles(env, Date.now() + 1000)).toBe(1);
    expect(await env.MEDIA.head(orphan)).toBeNull();
    const kept = parseUploadedThemeKey(checked.version!.key)!;
    expect(await env.MEDIA.head(`themes/${kept.themeId}/${kept.versionId}/bundle.json`)).not.toBeNull();
  });
});
