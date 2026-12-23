// Appearance › Style: photo frames, the full-screen view switch, text alignment and uploaded fonts
// (AppearanceStylePhotos, AppearanceStyleText and AppearanceStyleFontUpload mockups).

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { FONT_LIMITS } from "../src/config";
import { DEFAULT_SETTINGS, type SettingsGroups } from "../src/db/settings";
import { checkFamilyName, checkWoff2, FontError, fontKey, fontSource, keyForFontSource } from "../src/fonts/fonts";
import { styleClasses, styleVariables } from "../src/render/document";
import { call, signedInAs } from "./helpers";

type Appearance = SettingsGroups["appearance"];

/** The smallest file the server takes as WOFF2: the signature and a 48-byte header whose length field matches. */
function woff2(bytes = 64): Uint8Array {
  const file = new Uint8Array(bytes);
  file.set([0x77, 0x4f, 0x46, 0x32]);
  new DataView(file.buffer).setUint32(8, bytes);
  return file;
}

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
    const css = styleVariables(appearance({ headingFont: "Field Notes" }), {}, [{ family: "Field Notes", style: "italic", url: "/_kaku/site/italic.abc.woff2" }]);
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

  it("switches a menu that uses a removed font back to the theme's font, and deletes its files", async () => {
    const cookie = await signedInAs("fonts-remove@site.example", "owner");
    const { font } = (await (await upload(cookie, fontForm("Ledger", { regular: woff2(), bold: woff2() }))).json()) as { font: { id: string } };
    const current = await readAppearance(cookie);
    expect((await saveAppearance(cookie, { ...current, bodyFont: "Ledger" })).status).toBe(200);
    const removed = await call(`/ctrl/api/appearance/fonts/${font.id}`, { method: "DELETE", cookie });
    expect(removed.status).toBe(200);
    const after = await readAppearance(cookie);
    expect(after.bodyFont).toBe(DEFAULT_SETTINGS.appearance.bodyFont);
    expect(after.headingFont).toBe(current.headingFont);
    expect(await env.MEDIA.get(fontKey(font.id, "bold"))).toBeNull();
    expect((await call(fontSource(font.id, "regular"))).status).toBe(404);
    const audit = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'font_removed' AND target = ?").bind(font.id).first<{ n: number }>();
    expect(audit?.n).toBe(1);
  });
});
