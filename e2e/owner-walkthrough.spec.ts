// One owner restyles one site from start to end: colours, a Coolors palette, fonts, both colour modes, a phone, one
// save, another theme and back, and an earlier site version. What counts is what a signed-out visitor gets at addresses
// they have read before. The pictures taken on the way stay in the test's output folder.

import { readFileSync } from "node:fs";
import type { Page } from "playwright/test";
import { expect, expectTheme, slugOf, test, toast, visitorGets, visitorSees } from "./site";

const COOLORS_LINK = "https://coolors.co/606c38-283618-fefae0-dda15e-bc6c25";
const UPLOADED_FONT = new URL("../public/_kaku/fonts/courier-prime-latin-400-normal.woff2", import.meta.url);
const READ_BEFORE = ["/", "/blog", "/slow-mornings", "/about"];
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

const text = (words: string, marks?: object[]) => ({ type: "text", text: words, ...(marks ? { marks } : {}) });
const ARTICLE = JSON.stringify({
  type: "doc",
  content: [
    { type: "paragraph", content: [text("The first hour is "), text("a quiet one", [{ type: "link", attrs: { href: "https://example.com" } }]), text(".")] },
    { type: "heading", attrs: { level: 2 }, content: [text("Before the light")] },
    { type: "blockquote", content: [{ type: "paragraph", content: [text("A morning is a small room.")] }] },
    { type: "heading", attrs: { level: 3 }, content: [text("Tea first")] },
  ],
});

/** What a visitor's browser shows of the article. */
const lookOf = (page: Page) =>
  page.evaluate(() => {
    const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
    const font = (selector: string) => style(selector).fontFamily.split(",")[0]!.replaceAll('"', "");
    return {
      ground: style("body").backgroundColor, title: style(".entry-title").color, h2: style(".prose h2").color, h3: style(".prose h3").color, link: style(".prose a").color, bar: style(".prose blockquote").borderLeftColor,
      titleFont: font(".entry-title"), subheadFont: font(".prose h2"), bodyFont: font(".prose > p"),
    };
  });

test("an owner restyles the site, tries another theme, and goes back in time", async ({ site, admin, page, browser }, info) => {
  test.setTimeout(180_000);
  const picture = (at: Page, name: string) => at.screenshot({ path: info.outputPath(`${name}.png`) });
  await admin.write({ type: "post", title: "Slow mornings", body_json: ARTICLE });
  await admin.write({ type: "page", title: "About" });
  await admin.settings("general", { title: "Paper Boats" });
  await admin.send("PUT", "/menus/header", { items: [{ label: "About us", url: "/about" }] });
  const font = await page.context().request.post(`${site.origin}/ctrl/api/appearance/fonts`, { headers: { Origin: site.origin }, multipart: { family: "House Type", regular: { name: "house.woff2", mimeType: "font/woff2", buffer: readFileSync(UPLOADED_FONT) } } });
  expect(font.ok(), await font.text()).toBe(true);
  await visitorSees(site.origin, "/slow-mornings", "Paper Boats");

  const light = await browser.newContext({ colorScheme: "light" });
  const visitor = await light.newPage();
  for (const path of READ_BEFORE) await visitor.goto(site.origin + path);
  await visitor.goto(`${site.origin}/slow-mornings`);
  const authored = await lookOf(visitor);
  await picture(visitor, "1-site-before");

  const preview = page.frameLocator(".st-site");
  const inPreview = (selector: string, property = "color") => preview.locator(selector).first().evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
  const swatch = (id: string) => page.locator(`.st-grid [data-swatch="${id}"]`);
  const swatchHex = page.locator(".st-grid").getByLabel("Hex colour");
  const partHex = page.locator(".st-controls").getByLabel("Hex colour");
  const group = (name: string) => page.locator(".st-group-head", { hasText: name });
  const part = (id: string) => page.locator(`[data-part="${id}"]`);
  const pickFont = async (search: string, name: RegExp) => {
    await page.locator(".st-controls").getByRole("button", { name: /^Font: / }).click();
    await page.getByLabel("Search fonts").fill(search);
    await page.getByRole("button", { name }).click();
    await page.getByRole("button", { name: "Done" }).click();
  };
  const save = async () => {
    await page.getByRole("button", { name: "Save changes" }).first().click();
    await expect(page.locator(".page-actions .st-state")).toHaveText(/Live/, { timeout: 15_000 });
  };

  await page.goto(`${site.origin}/ctrl/appearance/style`);
  await expect(preview.locator(".prose a").first()).toBeAttached();
  await page.getByRole("radio", { name: "Automatic", exact: true }).check({ force: true });

  await test.step("a linked swatch", async () => {
    await swatch("accent").click();
    await swatchHex.fill("#5B21B6");
    await expect.poll(() => inPreview(".prose a")).toBe(rgb("#5B21B6"));
    await expect.poll(() => inPreview(".prose blockquote", "border-left-color")).toBe(rgb("#5B21B6"));
    await swatch("accent").click();
  });

  await test.step("the Coolors palette", async () => {
    await page.getByRole("button", { name: "Import palette" }).click();
    await page.getByLabel("Paste a Coolors link").fill(COOLORS_LINK);
    await expect(page.locator(".st-strip .st-code")).toHaveText(["#606C38", "#283618", "#FEFAE0", "#DDA15E", "#BC6C25"]);
    await expect.poll(() => inPreview("body", "background-color")).toBe(rgb("#FEFAE0"));
    await picture(page, "2-import");
    await page.getByRole("button", { name: "Use palette" }).click();
  });

  await test.step("the background, a heading, a subheading and the links, each on its own", async () => {
    await swatch("page").click();
    await swatchHex.fill("#FFFBEB");
    await swatch("page").click();
    for (const [name, id, hex] of [["Titles and headings", "title", "#7C2D12"], [null, "h2", "#166534"], ["Links", "links", "#0F4C81"]] as const) {
      if (name) await group(name).click();
      await part(id).click();
      await page.getByRole("radio", { name: "Its own colour" }).check({ force: true });
      await partHex.fill(hex);
    }
    await expect.poll(() => inPreview(".prose h2")).toBe(rgb("#166534"));
    expect(await inPreview(".prose h3"), "H3 stays as it was").not.toBe(rgb("#166534"));
  });

  await test.step("a font of another theme, and an uploaded one for the subheadings", async () => {
    await group("Titles and headings").click();
    await part("title").click();
    await pickFont("playfair", /^Playfair Display/);
    await part("subheads").click();
    await pickFont("house", /^House Type/);
    await expect.poll(() => inPreview(".entry-title", "font-family")).toContain("Playfair Display");
    await expect.poll(() => inPreview(".prose h2", "font-family")).toContain("House Type");
  });

  await test.step("the dark palette, and a phone", async () => {
    await page.getByRole("radio", { name: "Dark colours" }).check({ force: true });
    await swatch("page").click();
    await swatchHex.fill("#0B2027");
    await expect.poll(() => inPreview("body", "background-color")).toBe(rgb("#0B2027"));
    await page.getByRole("radio", { name: "Light colours" }).check({ force: true });
    await page.getByRole("radio", { name: "Phone" }).check({ force: true });
    await expect.poll(() => preview.locator("body").evaluate(() => innerWidth)).toBe(390);
    await picture(page, "3-style-phone");
  });

  await visitor.reload();
  expect(await lookOf(visitor), "nothing is public before Save changes").toEqual(authored);
  await save();

  const styled = await test.step("the visitor gets it at the addresses they had open", async () => {
    await visitor.reload();
    const look = await lookOf(visitor);
    expect(look).toEqual({ ...look, ground: rgb("#FFFBEB"), title: rgb("#7C2D12"), h2: rgb("#166534"), link: rgb("#0F4C81"), titleFont: "Playfair Display", subheadFont: "House Type", bodyFont: authored.bodyFont });
    expect(look.h3).not.toBe(look.h2);
    await visitor.evaluate(() => document.fonts.ready);
    expect(await visitor.evaluate(() => [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replaceAll('"', "")))).toEqual(expect.arrayContaining(["Playfair Display", "House Type"]));
    await picture(visitor, "4-site-after");
    for (const path of READ_BEFORE) {
      await visitor.goto(site.origin + path);
      expect(await visitor.evaluate(() => getComputedStyle(document.body).backgroundColor), path).toBe(rgb("#FFFBEB"));
    }
    const dark = await browser.newContext({ colorScheme: "dark" });
    const atNight = await dark.newPage();
    await atNight.goto(`${site.origin}/slow-mornings`);
    expect((await lookOf(atNight)).ground).toBe(rgb("#0B2027"));
    await picture(atNight, "5-site-dark");
    await dark.close();
    return look;
  });

  const useTheme = async (label: string) => {
    await page.goto(`${site.origin}/ctrl/appearance`);
    await page.getByRole("article", { name: `${label} theme`, exact: true }).getByRole("button", { name: "Use this theme" }).click();
    await page.locator(".ap-save-bar").getByRole("button", { name: "Save changes" }).click();
    await toast(page, `Your site now uses ${label}.`);
  };

  await test.step("only the colours are copied to another theme", async () => {
    await useTheme("Reference");
    await visitor.goto(`${site.origin}/slow-mornings`);
    await expectTheme(visitor, "reference");
    const plain = await lookOf(visitor);
    await page.goto(`${site.origin}/ctrl/appearance/style`);
    await page.getByRole("button", { name: "Copy styles from…" }).click();
    await page.getByLabel("Theme", { exact: true }).selectOption({ label: "Minimal" });
    await picture(page, "6-copy-styles");
    await page.getByRole("button", { name: "Copy styles", exact: true }).click();
    await save();
    await visitor.reload();
    const copied = await lookOf(visitor);
    expect(copied.ground).toBe(rgb("#FFFBEB"));
    expect([copied.titleFont, copied.subheadFont, copied.bodyFont]).toEqual([plain.titleFont, plain.subheadFont, plain.bodyFont]);
    await picture(visitor, "7-reference");
  });

  await admin.write({ type: "post", title: "Written in Reference" });
  await visitorGets(site.origin, "/written-in-reference", 200);
  await useTheme("Minimal");
  await visitor.goto(`${site.origin}/slow-mornings`);
  await expectTheme(visitor, "minimal");
  expect(await lookOf(visitor), "the first theme comes back as it was saved").toEqual(styled);
  await visitor.goto(`${site.origin}/blog`);
  await expect(visitor.locator("main")).toContainText("Written in Reference");

  await test.step("an earlier site version, then an everyday change", async () => {
    const { versions } = await admin.send<{ versions: { generation: number }[] }>("GET", "/site-versions");
    const kept = `v${versions[0]!.generation}`;
    await admin.settings("general", { title: "Another name" });
    const { settings } = await admin.send<{ settings: { appearance: Record<string, unknown> } }>("GET", "/settings");
    await admin.send("PUT", "/appearance", { ...settings.appearance, styles: {} });
    await visitorSees(site.origin, "/slow-mornings", "Another name");
    await page.goto(`${site.origin}/ctrl/settings/versions`);
    await page.getByRole("button", { name: `Make live: ${kept}` }).click();
    await page.getByRole("dialog").getByRole("button", { name: `Make ${kept} live` }).click();
    await toast(page, new RegExp(`${kept} is (live|going live)`));
    await visitorSees(site.origin, "/slow-mornings", "Paper Boats");
    await admin.write({ type: "post", title: "After going back", slug: slugOf("After going back") });
    await visitorGets(site.origin, "/after-going-back", 200);
    await visitor.goto(`${site.origin}/slow-mornings`);
    expect(await lookOf(visitor), "a new post keeps the restored look").toEqual(styled);
    await expect(visitor).toHaveTitle(/Paper Boats/);
    await picture(visitor, "8-restored");
  });
  await light.close();
});
