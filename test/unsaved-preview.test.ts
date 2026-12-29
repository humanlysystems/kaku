// The theme preview shows the person's unsaved Appearance changes, to them alone, and saves nothing.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { runCron } from "../src/cron";
import type { Section, SettingsGroups } from "../src/db/settings";
import { PREVIEW_DRAFTS } from "../src/config";
import { randomId } from "../src/lib/crypto";
import { manifestFor } from "../themes/manifests";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

let cookie = "";
let saved: { appearance: SettingsGroups["appearance"]; sections: Section[] };
const readSaved = async () => (await (await call("/ctrl/api/appearance", { cookie })).json()) as typeof saved;
const tab = randomId();
const keep = (body: object, draft = tab, as = cookie) => call(`/ctrl/api/appearance/preview/${draft}`, { method: "PUT", cookie: as, body });
/** Keeps a draft and answers the name its preview addresses carry. */
const kept = async (body: object, draft = tab, theme = "minimal"): Promise<string> => {
  const answer = await keep(body, draft);
  expect(answer.status).toBe(200);
  return `${theme}@${draft}.${((await answer.json()) as { revision: number }).revision}`;
};
const open = (name: string, path = "", as = cookie) => call(`/ctrl/theme-preview/${name}${path}`, { cookie: as });
const page = async (name: string, path = "", as = cookie) => (await open(name, path, as)).text();
const sheets = (html: string) => [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => match[1]!);
const styles = async (html: string) => (await Promise.all(sheets(html).map(async (address) => {
  const sheet = await call(address, { cookie });
  expect(sheet.status).toBe(200);
  return sheet.text();
}))).join("\n");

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
    const html = await page(await kept(unsaved()), "/blog");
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

  it("shows them to nobody else, and never in a preview that does not name them", async () => {
    const name = await kept(unsaved());
    expect(await page("minimal")).not.toContain("An unsaved footer");
    const other = await signedInAs("unsaved-preview-other@site.example", "owner");
    const refused = await open(name, "", other);
    expect(refused.status).toBe(410);
    expect(await refused.text()).not.toContain("An unsaved footer");
    expect((await call(sheets(await page(name))[1]!, { cookie: other })).status).toBe(404);
    expect((await call(`/ctrl/theme-preview/${name}`)).status).toBe(401);
  });

  it("keeps two tabs apart", async () => {
    const second = randomId();
    const first = await kept(unsaved());
    const other = await kept({ ...unsaved(), appearance: { ...saved.appearance, accent: "#1F6B37", footerText: "The second tab" } }, second);
    for (const [name, words, accent] of [[first, "An unsaved footer", "#1D4ED8"], [other, "The second tab", "#1F6B37"]] as const) {
      const html = await page(name);
      expect(html).toContain(words);
      expect(await styles(html)).toContain(accent);
    }
  });

  it("draws a page, its links and its styles from the one draft its address names, whatever was sent since", async () => {
    const earlier = await kept(unsaved());
    const html = await page(earlier);
    const later = await kept({ ...unsaved(), appearance: { ...saved.appearance, accent: "#1F6B37", footerText: "A later footer" } });
    expect(later).not.toBe(earlier);
    // The page was read before the change and asks for its styles after it.
    expect(await styles(html)).toContain("#1D4ED8");
    expect(html).toContain(`href="/ctrl/theme-preview/${earlier}/blog"`);
    expect(await page(earlier, "/blog")).toContain("An unsaved footer");
    expect(await page(later, "/blog")).toContain("A later footer");
  });

  it("belongs to the theme it was made for, and is gone once dropped", async () => {
    const name = await kept(unsaved());
    expect((await open(name.replace("minimal", "satori"))).status).toBe(410);
    expect((await call(`/ctrl/api/appearance/preview/${tab}`, { method: "DELETE", cookie })).status).toBe(204);
    expect((await open(name)).status).toBe(410);
  });

  it("ends on time, and holds a bounded number of drafts", async () => {
    const ended = await kept(unsaved());
    await env.DB.prepare("UPDATE appearance_previews SET expires_at = '2020-01-01T00:00:00.000Z' WHERE draft_id = ?").bind(tab).run();
    expect((await open(ended)).status).toBe(410);
    await runCron(env);
    const count = async (where = "1 = 1") => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM appearance_previews WHERE ${where}`).first<{ n: number }>())!.n;
    expect(await count(`draft_id = '${tab}'`)).toBe(0);

    const busy = randomId();
    const names: string[] = [];
    for (let n = 0; n < PREVIEW_DRAFTS.revisions + 2; n += 1) names.push(await kept(unsaved(), busy));
    expect(await count(`draft_id = '${busy}'`)).toBe(PREVIEW_DRAFTS.revisions);
    expect((await open(names[0]!)).status).toBe(410);
    expect((await open(names.at(-2)!)).status).toBe(200);
    for (let n = 0; n < PREVIEW_DRAFTS.perPerson + 1; n += 1) await kept(unsaved(), randomId());
    expect((await env.DB.prepare("SELECT COUNT(DISTINCT draft_id) AS n FROM appearance_previews").first<{ n: number }>())!.n).toBe(PREVIEW_DRAFTS.perPerson);
  });

  it("shows a colour of the owner's own from the palette, in this draft only", async () => {
    const own = { ...unsaved(), appearance: { ...saved.appearance, styles: { light: { palette: { accent: "#123456" } } } } };
    expect(await styles(await page(await kept(own)))).toContain("#123456");
    expect(await styles(await page("minimal"))).not.toContain("#123456");
    expect((await keep({ ...own, appearance: { ...own.appearance, styles: { light: { palette: { accent: "123456;}" } } } } })).status).toBe(400);
  });

  it("checks the draft like a save, and needs the same permission", async () => {
    expect((await keep({ ...unsaved(), appearance: { ...saved.appearance, accent: "#123456" } })).status).toBe(400);
    expect((await keep({ ...unsaved(), menus: { header: [{ label: "x", url: "javascript:alert(1)", children: [] }], footer: [] } })).status).toBe(400);
    expect((await keep(unsaved(), tab, await signedInAs("unsaved-preview-author@site.example", "author"))).status).toBe(403);
    expect((await keep(unsaved(), "not-a-draft")).status).toBe(400);
    expect(manifestFor("minimal").accents).toContain("#1D4ED8");
  });
});
