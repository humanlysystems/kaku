// The theme preview shows the person's unsaved Appearance changes, to them alone, and saves nothing.

import { beforeAll, describe, expect, it } from "vitest";
import type { Section, SettingsGroups } from "../src/db/settings";
import { manifestFor } from "../themes/manifests";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

let cookie = "";
let saved: { appearance: SettingsGroups["appearance"]; sections: Section[] };
const readSaved = async () => (await (await call("/ctrl/api/appearance", { cookie })).json()) as typeof saved;
const keep = (body: object, as = cookie) => call("/ctrl/api/appearance/preview", { method: "PUT", cookie: as, body });
const page = async (theme: string, path = "", as = cookie) => (await call(`/ctrl/theme-preview/${theme}${path}`, { cookie: as })).text();
const styles = async (html: string) => (await Promise.all([...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(async (match) => (await call(match[1]!, { cookie })).text()))).join("\n");

const menus = { header: [{ label: "Unsaved link", url: "/blog", children: [] }], footer: [] };
const unsaved = () => ({ appearance: { ...saved.appearance, accent: "#1D4ED8", footerText: "An unsaved footer" }, sections: saved.sections.map((section) => ({ ...section, layout: "cards", showDates: false })), menus });

describe("previewing unsaved changes", () => {
  beforeAll(async () => {
    cookie = await signedInAs("unsaved-preview@site.example", "owner");
    await publishEntry(cookie, "post", "unsaved-preview-post");
    await settleSite();
    saved = await readSaved();
    expect([saved.appearance.theme, saved.appearance.accent]).toEqual(["minimal", "#C2410C"]);
  });

  it("draws style, menus and layouts as they are in the draft, and leaves the site alone", async () => {
    const before = await page("minimal", "/blog");
    expect((await keep(unsaved())).status).toBe(204);
    const html = await page("minimal", "/blog");
    for (const text of ["An unsaved footer", "Unsaved link"]) {
      expect(before).not.toContain(text);
      expect(html).toContain(text);
    }
    const list = (text: string) => text.slice(text.indexOf("<main"), text.indexOf("</main>"));
    expect(list(before)).toContain("<time");
    expect(list(html)).not.toContain("<time");
    expect(await styles(html)).toContain("#1D4ED8");
    expect(await readSaved()).toEqual(saved);
  });

  it("shows them to nobody else", async () => {
    const other = await signedInAs("unsaved-preview-other@site.example", "owner");
    expect(await page("minimal", "", other)).not.toContain("An unsaved footer");
  });

  it("applies to the theme they were made for, and is gone once dropped", async () => {
    await keep(unsaved());
    expect(await page("satori")).not.toContain("An unsaved footer");
    expect((await call("/ctrl/api/appearance/preview", { method: "DELETE", cookie })).status).toBe(204);
    expect(await page("minimal")).not.toContain("An unsaved footer");
  });

  it("checks the draft like a save, and needs the same permission", async () => {
    expect((await keep({ ...unsaved(), appearance: { ...saved.appearance, accent: "#123456" } })).status).toBe(400);
    expect((await keep({ ...unsaved(), menus: { header: [{ label: "x", url: "javascript:alert(1)", children: [] }], footer: [] } })).status).toBe(400);
    expect((await keep(unsaved(), await signedInAs("unsaved-preview-author@site.example", "author"))).status).toBe(403);
    expect(manifestFor("minimal").accents).toContain("#1D4ED8");
  });
});
