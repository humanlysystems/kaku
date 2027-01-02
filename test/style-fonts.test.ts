// Appearance › Style: photo frames, the full-screen view switch, text alignment and uploaded fonts
// (AppearanceStylePhotos, AppearanceStyleText and AppearanceStyleFontUpload mockups).

import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { FONT_LIMITS } from "../src/config";
import { DEFAULT_SETTINGS, type SettingsGroups } from "../src/db/settings";
import { checkFamilyName, checkWoff2, FontError, fontKey, fontSource, keyForFontSource } from "../src/fonts/fonts";
import { RESTORED_FONTS_KEY } from "../src/publisher/state";
import { styleClasses, styleVariables } from "../src/render/style-variables";
import { call, settleSite, signedInAs } from "./helpers";
import { woff2 } from "./woff2";

type Appearance = SettingsGroups["appearance"];


function fontForm(family: string, files: Partial<Record<"regular" | "italic" | "bold", Uint8Array>>): FormData {
  const form = new FormData();
  form.set("family", family);
  for (const [style, bytes] of Object.entries(files)) form.set(style, new File([bytes], `${style}.woff2`, { type: "font/woff2" }));
  return form;
}

const upload = (cookie: string, form: FormData) => {
  const request = new Request(`${env.SITE_ORIGIN}/x`, { method: "POST", body: form });
  return request.arrayBuffer().then((raw) => call("/ctrl/api/appearance/fonts", { method: "POST", cookie, raw: new Uint8Array(raw), contentType: request.headers.get("Content-Type")! }));
};
const readAppearance = async (cookie: string) => ((await (await call("/ctrl/api/appearance", { cookie })).json()) as { appearance: Appearance }).appearance;
const saveAppearance = (cookie: string, body: object) => call("/ctrl/api/appearance", { method: "PUT", cookie, body });

describe("photos and text in the stylesheet", () => {
  const appearance = (changes: Partial<Appearance>): Appearance => ({ ...DEFAULT_SETTINGS.appearance, ...changes });

  it("gives themes the frame as variables and body classes", () => {
    const polaroid = appearance({ photos: { fullScreen: true, frame: "polaroid", frameColour: "cream", polaroidCaption: true } });
    expect(styleVariables(polaroid)).toContain("--photo-frame-colour:#F3EBD8;--photo-frame-side:14px;--photo-frame-bottom:56px;");
    expect(styleClasses(polaroid)).toEqual(["kaku-frame-polaroid", "kaku-caption-band", "kaku-photo-viewer"]);
    const thin = appearance({ photos: { fullScreen: false, frame: "thin", frameColour: "accent", polaroidCaption: true } });
    expect(styleVariables(thin)).toContain("--photo-frame-colour:var(--accent);--photo-frame-side:1px;");
    // The caption band belongs to the Polaroid frame only.
    expect(styleClasses(thin)).toEqual(["kaku-frame-thin"]);
  });

  it("reads appearance saved before photos existed as the defaults", () => {
    const { photos: _photos, textAlign: _align, ...older } = DEFAULT_SETTINGS.appearance;
    expect(styleClasses(older as Appearance)).toEqual(["kaku-frame-none", "kaku-photo-viewer"]);
  });

  it("justifies text only wider than a phone, with hyphenation", () => {
    expect(styleVariables(appearance({}))).toContain("--text-align:left;--text-hyphens:manual;");
    expect(styleVariables(appearance({}))).not.toContain("@media");
    expect(styleVariables(appearance({ textAlign: "justify" }))).toContain("@media (min-width: 641px){:root{--text-align:justify;--text-hyphens:auto;}}");
    expect(styleClasses(appearance({ textAlign: "justify" }))).toContain("kaku-text-justify");
  });

  it("writes an uploaded font's faces before the variables", () => {
    const css = styleVariables(appearance({ headingFont: "Field Notes" }), {}, [{ family: "Field Notes", weight: 400, slant: "italic", url: "/_kaku/site/italic.abc.woff2" }]);
    expect(css).toMatch(/^@font-face\{font-family:"Field Notes";src:url\("\/_kaku\/site\/italic\.abc\.woff2"\) format\("woff2"\);font-weight:400;font-style:italic;font-display:swap;\}/);
    expect(css).toContain('--font-heading:"Field Notes"');
  });
});

describe("Appearance › Style settings", () => {
  it("stores the photo settings and alignment, and refuses values the screen does not offer", async () => {
    const cookie = await signedInAs("style-photos@site.example", "owner");
    const current = await readAppearance(cookie);
    expect(current.photos).toEqual({ fullScreen: true, frame: "none", frameColour: "white", polaroidCaption: true });
    expect(current.textAlign).toBe("left");
    const photos = { fullScreen: false, frame: "wide", frameColour: "black", polaroidCaption: false };
    expect((await saveAppearance(cookie, { ...current, photos, textAlign: "justify" })).status).toBe(200);
    expect(await readAppearance(cookie)).toMatchObject({ photos, textAlign: "justify" });
    expect((await saveAppearance(cookie, { ...current, photos: { ...photos, frame: "ornate" } })).status).toBe(400);
    expect((await saveAppearance(cookie, { ...current, photos: { ...photos, frameColour: "#FF0000" } })).status).toBe(400);
    expect((await saveAppearance(cookie, { ...current, textAlign: "center" })).status).toBe(400);
  });
});

describe("uploaded font files", () => {
  it("accepts a WOFF2 file and refuses anything else", () => {
    expect(() => checkWoff2(woff2(), "regular")).not.toThrow();
    const ttf = woff2();
    ttf.set([0x00, 0x01, 0x00, 0x00]);
    expect(() => checkWoff2(ttf, "regular")).toThrow("not a WOFF2 font");
    expect(() => checkWoff2(woff2().subarray(0, 40), "regular")).toThrow("not a WOFF2 font");
    const cut = woff2(80).subarray(0, 64);
    expect(() => checkWoff2(cut, "bold")).toThrow("damaged");
    expect(() => checkWoff2(woff2(FONT_LIMITS.fileBytes + 1), "italic")).toThrow("larger than 2 MB");
  });

  it("refuses a file with a WOFF2 header and nothing that makes it a font", () => {
    // The signature and a length that matches, and zeros after: what passed before the structure was read.
    const headerOnly = new Uint8Array(48);
    headerOnly.set([0x77, 0x4f, 0x46, 0x32]);
    new DataView(headerOnly.buffer).setUint32(8, 48);
    expect(() => checkWoff2(headerOnly, "regular")).toThrow("not a WOFF2 font");
    expect(() => checkWoff2(woff2(64, { numTables: 0 }), "regular")).toThrow("not a WOFF2 font");
    // Forty tables cannot be listed in sixteen bytes.
    expect(() => checkWoff2(woff2(64, { numTables: 40 }), "regular")).toThrow("not a WOFF2 font");
    expect(() => checkWoff2(woff2(64, { totalSfntSize: 20 }), "regular")).toThrow("not a WOFF2 font");
    expect(() => checkWoff2(woff2(64, { totalSfntSize: 0xffffffff }), "regular")).toThrow("not a WOFF2 font");
    expect(() => checkWoff2(woff2(64, { totalCompressedSize: 0 }), "regular")).toThrow("not a WOFF2 font");
    expect(() => checkWoff2(woff2(64, { totalCompressedSize: 15 }), "regular")).toThrow("not a WOFF2 font");
    // Compressed data that stops well short of the end leaves bytes nothing accounts for.
    expect(() => checkWoff2(woff2(64, { totalCompressedSize: 4 }), "regular")).toThrow("not a WOFF2 font");
    // A table length written with a leading zero byte is not a valid UIntBase128.
    const leadingZero = woff2();
    leadingZero[49] = 0x80;
    expect(() => checkWoff2(leadingZero, "regular")).toThrow("not a WOFF2 font");
    expect(() => checkWoff2(woff2(64, { flavor: 0x74746366 }), "regular")).toThrow("font collection");
  });

  it("takes a family name that is safe in the stylesheet", () => {
    expect(checkFamilyName("  Field   Notes ")).toBe("Field Notes");
    expect(checkFamilyName("Brandon’s Grotesque")).toBe("Brandon’s Grotesque");
    for (const name of ["", "x".repeat(FONT_LIMITS.familyNameChars + 1), 'Evil"; } body { color: red', "-Leading"]) expect(() => checkFamilyName(name)).toThrow(FontError);
  });

  it("maps a font's public address to its R2 key and nothing else", () => {
    const id = "0123456789abcdef0123456789abcdef";
    expect(keyForFontSource(fontSource(id, "bold"))).toBe(fontKey(id, "bold"));
    expect(keyForFontSource(`/_kaku/uploaded-fonts/${id}/../media.woff2`)).toBeNull();
    expect(keyForFontSource("/_kaku/uploaded-fonts/short/regular.woff2")).toBeNull();
  });
});

describe("Your fonts", () => {
  it("uploads a family, serves it from the site with a long cache, lists it in the font menus and refuses a second of the same name", async () => {
    const cookie = await signedInAs("fonts-upload@site.example", "owner");
    const response = await upload(cookie, fontForm("Field Notes", { regular: woff2(), italic: woff2(72) }));
    expect(response.status, await response.clone().text()).toBe(201);
    const { font } = (await response.json()) as { font: { id: string; styles: string[]; bytes: number } };
    expect(font).toMatchObject({ styles: ["regular", "italic"], bytes: 136 });

    const served = await call(fontSource(font.id, "italic"));
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("font/woff2");
    expect(served.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const current = await readAppearance(cookie);
    expect((await saveAppearance(cookie, { ...current, headingFont: "Field Notes" })).status).toBe(200);
    expect((await saveAppearance(cookie, { ...current, bodyFont: "Not Uploaded" })).status).toBe(400);

    expect((await upload(cookie, fontForm("field notes", { regular: woff2() }))).status).toBe(400);
    await call(`/ctrl/api/appearance/fonts/${font.id}`, { method: "DELETE", cookie });
  });

  it("needs the regular file, refuses a theme font's name and a file that is not WOFF2, and is for owners and editors only", async () => {
    const cookie = await signedInAs("fonts-refused@site.example", "owner");
    expect((await upload(cookie, fontForm("Only Bold", { bold: woff2() }))).status).toBe(400);
    const notWoff2 = new TextEncoder().encode("<svg></svg>".padEnd(64, " "));
    expect((await upload(cookie, fontForm("Pretend", { regular: notWoff2 }))).status).toBe(400);
    const themeFont = DEFAULT_SETTINGS.appearance.bodyFont;
    expect((await upload(cookie, fontForm(themeFont, { regular: woff2() }))).status).toBe(400);
    const author = await signedInAs("fonts-author@site.example", "author");
    expect((await upload(author, fontForm("Mine", { regular: woff2() }))).status).toBe(403);
    expect((await call("/ctrl/api/appearance/fonts", { cookie: author })).status).toBe(403);
  });

  it(`keeps at most ${FONT_LIMITS.families} families`, async () => {
    const cookie = await signedInAs("fonts-count@site.example", "owner");
    const ids: string[] = [];
    for (let index = 0; index < FONT_LIMITS.families; index++) {
      const response = await upload(cookie, fontForm(`Count ${index}`, { regular: woff2() }));
      expect(response.status).toBe(201);
      ids.push(((await response.json()) as { font: { id: string } }).font.id);
    }
    expect((await upload(cookie, fontForm("One Too Many", { regular: woff2() }))).status).toBe(409);
    for (const id of ids) await call(`/ctrl/api/appearance/fonts/${id}`, { method: "DELETE", cookie });
  });

  it("switches a menu that uses a removed font back to the theme's font", async () => {
    const cookie = await signedInAs("fonts-remove@site.example", "owner");
    const { font } = (await (await upload(cookie, fontForm("Ledger", { regular: woff2(), bold: woff2() }))).json()) as { font: { id: string } };
    const current = await readAppearance(cookie);
    expect((await saveAppearance(cookie, { ...current, bodyFont: "Ledger" })).status).toBe(200);
    const removed = await call(`/ctrl/api/appearance/fonts/${font.id}`, { method: "DELETE", cookie });
    expect(removed.status).toBe(200);
    const after = await readAppearance(cookie);
    expect(after.bodyFont).toBe(DEFAULT_SETTINGS.appearance.bodyFont);
    expect(after.headingFont).toBe(current.headingFont);
    const audit = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'font_removed' AND target = ?").bind(font.id).first<{ n: number }>();
    expect(audit?.n).toBe(1);
  });
});

describe("removed fonts and earlier site versions", () => {
  /** Every stylesheet the live home page links, joined, to look for the faces it declares. */
  async function liveStylesheets(): Promise<string> {
    const home = await (await call("/")).text();
    const links = [...home.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => match[1]!);
    return (await Promise.all(links.map(async (link) => (await call(link)).text()))).join("\n");
  }

  const uploadFont = async (cookie: string, family: string): Promise<string> => ((await (await upload(cookie, fontForm(family, { regular: woff2() }))).json()) as { font: { id: string } }).font.id;
  const liveVersion = () => env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<string>("id");

  it("keeps a removed font's files while a kept site version uses it, and Make live draws that version in it", { timeout: 60_000 }, async () => {
    const cookie = await signedInAs("fonts-versions@site.example", "owner");
    const id = await uploadFont(cookie, "Archive Serif");
    const current = await readAppearance(cookie);
    expect((await saveAppearance(cookie, { ...current, headingFont: "Archive Serif" })).status).toBe(200);
    await settleSite();
    const withFont = await liveVersion();
    expect(await liveStylesheets()).toContain('font-family:"Archive Serif"');

    expect((await call(`/ctrl/api/appearance/fonts/${id}`, { method: "DELETE", cookie })).status).toBe(200);
    await settleSite();
    expect(await liveStylesheets()).not.toContain('font-family:"Archive Serif"');
    // The clean-up after that build ran, and the earlier version still needs the file.
    expect(await env.MEDIA.get(fontKey(id, "regular"))).not.toBeNull();

    expect((await call(`/ctrl/api/site-versions/${withFont}/make-live`, { cookie, body: {} })).status).toBe(202);
    await settleSite();
    expect(await liveStylesheets()).toContain('font-family:"Archive Serif"');

    // The font is in Your fonts again, so a save of something else keeps it.
    expect(await env.DB.prepare("SELECT family FROM fonts WHERE id = ?").bind(id).first("family")).toBe("Archive Serif");
    expect(await env.DB.prepare("SELECT 1 FROM removed_fonts WHERE id = ?").bind(id).first()).toBeNull();
    const restored = await readAppearance(cookie);
    expect(restored.headingFont).toBe("Archive Serif");
    expect((await saveAppearance(cookie, { ...restored, footerText: "After the restore" })).status).toBe(200);
    await settleSite();
    expect(await liveStylesheets()).toContain('font-family:"Archive Serif"');

    // Another font is a choice of its own, and the restored list stops applying.
    expect((await saveAppearance(cookie, { ...restored, headingFont: current.headingFont })).status).toBe(200);
    await settleSite();
    expect(await env.DB.prepare("SELECT 1 FROM published_state WHERE key = ?").bind(RESTORED_FONTS_KEY).first()).toBeNull();
    expect(await liveStylesheets()).not.toContain('font-family:"Archive Serif"');
  });

  it("does the same for a font that only the subheadings use", { timeout: 60_000 }, async () => {
    const cookie = await signedInAs("fonts-one-part@site.example", "owner");
    const id = await uploadFont(cookie, "Subhead Sans");
    const current = await readAppearance(cookie);
    expect((await saveAppearance(cookie, { ...current, styles: { type: { subheads: { font: "Subhead Sans" } } } })).status).toBe(200);
    await settleSite();
    const withFont = await liveVersion();
    expect(await liveStylesheets()).toContain('font-family:"Subhead Sans"');

    expect((await call(`/ctrl/api/appearance/fonts/${id}`, { method: "DELETE", cookie })).status).toBe(200);
    await settleSite();
    expect((await readAppearance(cookie)).styles).toBeUndefined();
    expect(await liveStylesheets()).not.toContain("Subhead Sans");
    expect(await env.MEDIA.get(fontKey(id, "regular"))).not.toBeNull();

    expect((await call(`/ctrl/api/site-versions/${withFont}/make-live`, { cookie, body: {} })).status).toBe(202);
    await settleSite();
    expect(await liveStylesheets()).toContain('font-family:"Subhead Sans"');
    expect(await env.DB.prepare("SELECT family FROM fonts WHERE id = ?").bind(id).first("family")).toBe("Subhead Sans");
    const restored = await readAppearance(cookie);
    expect(restored.styles).toEqual({ type: { subheads: { font: "Subhead Sans" } } });
    expect((await saveAppearance(cookie, { ...restored, footerText: "After" })).status).toBe(200);
    await settleSite();
    expect(await liveStylesheets()).toContain('font-family:"Subhead Sans"');
    expect((await saveAppearance(cookie, { ...restored, styles: {} })).status).toBe(200);
    await settleSite();
  });

  it("draws the restored version in its own file while a font uploaded since has the same name", { timeout: 60_000 }, async () => {
    const cookie = await signedInAs("fonts-same-name@site.example", "owner");
    const first = await uploadFont(cookie, "Twice Uploaded");
    const current = await readAppearance(cookie);
    expect((await saveAppearance(cookie, { ...current, headingFont: "Twice Uploaded" })).status).toBe(200);
    await settleSite();
    const withFirst = await liveVersion();
    expect((await call(`/ctrl/api/appearance/fonts/${first}`, { method: "DELETE", cookie })).status).toBe(200);
    const second = await uploadFont(cookie, "Twice Uploaded");
    await settleSite();
    expect((await call(`/ctrl/api/site-versions/${withFirst}/make-live`, { cookie, body: {} })).status).toBe(202);
    await settleSite();
    expect((await saveAppearance(cookie, { ...(await readAppearance(cookie)), footerText: "Same name" })).status).toBe(200);
    await settleSite();
    const drawn = await env.DB.prepare("SELECT fonts_json FROM site_versions WHERE status = 'live'").first<string>("fonts_json");
    expect(JSON.parse(drawn!)).toEqual([first]);
    expect(await env.DB.prepare("SELECT id FROM fonts WHERE family = 'Twice Uploaded'").first("id")).toBe(second);
    expect((await saveAppearance(cookie, { ...(await readAppearance(cookie)), headingFont: current.headingFont })).status).toBe(200);
    await settleSite();
  });

  it("deletes a removed font's files at the next clean-up when no kept site version used it", { timeout: 30_000 }, async () => {
    const cookie = await signedInAs("fonts-unused@site.example", "owner");
    const id = await uploadFont(cookie, "Never Used");
    expect((await call(`/ctrl/api/appearance/fonts/${id}`, { method: "DELETE", cookie })).status).toBe(200);
    await settleSite();
    expect(await env.MEDIA.get(fontKey(id, "regular"))).toBeNull();
    expect((await call(fontSource(id, "regular"))).status).toBe(404);
    expect(await env.DB.prepare("SELECT 1 FROM removed_fonts WHERE id = ?").bind(id).first()).toBeNull();
  });
});

describe("a font upload that fails", () => {
  const storedFontKeys = async () => (await env.MEDIA.list({ prefix: "fonts/" })).objects.map((object) => object.key).sort();

  it("deletes the files it wrote when the database refuses the row with an error", { timeout: 30_000 }, async () => {
    const cookie = await signedInAs("fonts-d1-error@site.example", "owner");
    const before = await storedFontKeys();
    await env.DB.exec("CREATE TRIGGER fail_font_insert BEFORE INSERT ON fonts WHEN NEW.family = 'Breaks Here' BEGIN SELECT RAISE(ABORT, 'refused for the test'); END");
    try {
      expect((await upload(cookie, fontForm("Breaks Here", { regular: woff2(), bold: woff2() }))).status).toBe(500);
    } finally {
      await env.DB.exec("DROP TRIGGER fail_font_insert");
    }
    expect(await storedFontKeys()).toEqual(before);
  });

  it("writes the row and its audit entry together, so neither is left without the other", { timeout: 30_000 }, async () => {
    const cookie = await signedInAs("fonts-audit-error@site.example", "owner");
    const before = await storedFontKeys();
    await env.DB.exec("CREATE TRIGGER fail_font_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'font_uploaded' BEGIN SELECT RAISE(ABORT, 'refused for the test'); END");
    try {
      expect((await upload(cookie, fontForm("Audit Breaks", { regular: woff2() }))).status).toBe(500);
    } finally {
      await env.DB.exec("DROP TRIGGER fail_font_audit");
    }
    expect(await env.DB.prepare("SELECT 1 FROM fonts WHERE family = 'Audit Breaks'").first()).toBeNull();
    expect(await storedFontKeys()).toEqual(before);
  });
});

describe("saving a font while it is removed", () => {
  it("never leaves the settings naming a font that is gone", { timeout: 60_000 }, async () => {
    const cookie = await signedInAs("fonts-race@site.example", "owner");
    for (let round = 0; round < 5; round++) {
      const family = `Racing ${round}`;
      const { font } = (await (await upload(cookie, fontForm(family, { regular: woff2() }))).json()) as { font: { id: string } };
      const current = await readAppearance(cookie);
      const remove = () => call(`/ctrl/api/appearance/fonts/${font.id}`, { method: "DELETE", cookie });
      const [saved, removed] = await Promise.all([saveAppearance(cookie, { ...current, bodyFont: family }), remove()]);
      const present = () => env.DB.prepare("SELECT family FROM fonts WHERE id = ?").bind(font.id).first<string>("family");
      if (removed.status === 409) {
        // The save picked a previously unused font after the delete read the settings.
        // The guarded delete must leave both the selection and the actual font intact.
        expect(saved.status).toBe(200);
        expect(await present()).toBe(family);
        expect((await readAppearance(cookie)).bodyFont).toBe(family);
        expect((await remove()).status).toBe(200);
      } else {
        expect(removed.status).toBe(200);
        expect([200, 400]).toContain(saved.status);
      }
      expect(await present()).toBeNull();
      expect((await readAppearance(cookie)).bodyFont, `round ${round}, save answered ${saved.status}`).not.toBe(family);
    }
  });
});

/**
 * Runs `between` once, just before the batch that follows the first statement whose SQL contains
 * `marker`: the moment after a request has read what it needs and before it writes. This places a
 * second request's write exactly in that gap, which two real requests reach only by chance.
 */
function writeJustBeforeBatch(marker: string, between: () => Promise<unknown>): () => void {
  let armed = false;
  const prepare = env.DB.prepare.bind(env.DB);
  const batch = env.DB.batch.bind(env.DB);
  const prepareSpy = vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
    if (sql.includes(marker)) armed = true;
    return prepare(sql);
  });
  const batchSpy = vi.spyOn(env.DB, "batch").mockImplementation((async (statements: D1PreparedStatement[]) => {
    if (armed) {
      armed = false;
      prepareSpy.mockRestore();
      await between();
    }
    return batch(statements);
  }) as typeof env.DB.batch);
  return () => {
    prepareSpy.mockRestore();
    batchSpy.mockRestore();
  };
}

describe("removing a font while a save picks it", () => {
  it("refuses the removal of a font that looked unused when a save chose it after the read", async () => {
    const cookie = await signedInAs("fonts-unused-race@site.example", "owner");
    const { font } = (await (await upload(cookie, fontForm("Late Pick", { regular: woff2() }))).json()) as { font: { id: string } };
    const current = await readAppearance(cookie);
    const restore = writeJustBeforeBatch("DELETE FROM fonts WHERE id", () =>
      env.DB.prepare("INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES ('appearance', ?, ?, 'test') ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json")
        .bind(JSON.stringify({ ...current, bodyFont: "Late Pick" }), new Date().toISOString())
        .run(),
    );
    let removed: Response;
    try {
      removed = await call(`/ctrl/api/appearance/fonts/${font.id}`, { method: "DELETE", cookie });
    } finally {
      restore();
    }
    expect(removed.status).toBe(409);
    expect(await env.DB.prepare("SELECT 1 FROM fonts WHERE id = ?").bind(font.id).first()).not.toBeNull();
    expect((await readAppearance(cookie)).bodyFont).toBe("Late Pick");
    expect((await saveAppearance(cookie, current)).status).toBe(200);
    expect((await call(`/ctrl/api/appearance/fonts/${font.id}`, { method: "DELETE", cookie })).status).toBe(200);
  });

  it("refuses a Settings save of the appearance that names a font removed after the check", async () => {
    const cookie = await signedInAs("fonts-settings-race@site.example", "owner");
    const { font } = (await (await upload(cookie, fontForm("Gone Midway", { regular: woff2() }))).json()) as { font: { id: string } };
    const current = await readAppearance(cookie);
    const restore = writeJustBeforeBatch("INSERT INTO settings (key, value_json", () => env.DB.prepare("DELETE FROM fonts WHERE id = ?").bind(font.id).run());
    let saved: Response;
    try {
      saved = await call("/ctrl/api/settings/appearance", { method: "PUT", cookie, body: { ...current, headingFont: "Gone Midway" } });
    } finally {
      restore();
    }
    expect(saved.status).toBe(400);
    expect(((await saved.json()) as { field?: string }).field).toBe("headingFont");
    expect((await readAppearance(cookie)).headingFont).toBe(current.headingFont);
  });
});
