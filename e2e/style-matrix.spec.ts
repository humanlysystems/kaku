// Every colour and font control of every bundled theme does what it says, on the elements themselves: in the preview of an
// unsaved draft, and on the published page in the light and the dark setting of a visitor. The themes, their modes and
// their parts are read from the theme files, so a new theme is covered by being there.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { Page } from "playwright/test";
import { STYLE_PART_GROUPS, type StylePart } from "../src/render/style-parts";
import { type Admin, expect, slugOf, test, visitorSees } from "./site";

interface ThemeFile {
  modes: string[];
  defaultMode: string;
  accents: string[];
  fonts: { heading: string[]; body: string[] };
  style: { parts: Record<string, { type?: unknown }> };
}

const THEMES_FOLDER = new URL("../themes/", import.meta.url);
const THEMES = readdirSync(THEMES_FOLDER).filter((name) => existsSync(new URL(`${name}/templates`, THEMES_FOLDER))).sort();
const themeFile = (name: string) => JSON.parse(readFileSync(new URL(`${name}/theme.json`, THEMES_FOLDER), "utf8")) as ThemeFile;
const PARTS: Record<string, StylePart> = Object.assign({}, ...Object.values(STYLE_PART_GROUPS));
const GROUPS = 6;
/**
 * Parts these pages do not show: H2 and H3 each have a colour of their own here, no picture has a caption, and the search
 * highlight takes a search. Byline writes the tagline only in the introduction of a home page that has one.
 */
const NOT_HERE = ["subheads", "captions", "found"];
const ELSEWHERE: Record<string, string[]> = { all: NOT_HERE, byline: [...NOT_HERE, "tagline"] };
/** The colours of the light and the dark setting. "Auto" is a choice between them. */
const palettesOf = ({ modes }: ThemeFile) => modes.filter((mode): mode is "light" | "dark" => mode === "light" || mode === "dark");
const PAGES = ["", "/blog", "/everything", "/about", "/contact", "/harbour"];
/** No theme uses this font itself. */
const FONT = "Gluten";
/** States a page shows only while something is pointed at, focused or visited are in style.spec.ts. */
const isState = ({ selectors }: StylePart) => selectors.some((selector) => selector.includes(":"));

/** A colour for one part in one mode that no other part has. */
const colourOf = (place: number, mode: string) => `#${[40 + place * 4, mode === "dark" ? 200 : 100, 30].map((value) => value.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

const text = (words: string, marks?: object[]) => ({ type: "text", text: words, ...(marks ? { marks } : {}) });
const paragraph = (...content: object[]) => ({ type: "paragraph", content });
const EVERYTHING = JSON.stringify({
  type: "doc",
  content: [
    paragraph(text("Read "), text("the tide tables", [{ type: "link", attrs: { href: "https://example.com/" } }]), text(" and "), text("the log", [{ type: "code" }]), text(".")),
    { type: "heading", attrs: { level: 2 }, content: [text("On the water")] },
    { type: "heading", attrs: { level: 3 }, content: [text("Before noon")] },
    { type: "blockquote", content: [paragraph(text("Wait for the second bell."))] },
    { type: "bullet_list", content: [{ type: "list_item", content: [paragraph(text("Rope"))] }] },
    { type: "horizontal_rule" },
  ],
});

async function writeSite(admin: Admin): Promise<void> {
  await admin.write({ type: "post", title: "Everything", subtitle: "All blocks", excerpt: "Every kind of block.", tags: ["Walks"], body_json: EVERYTHING });
  await admin.write({ type: "post", title: "Bread", tags: ["Walks"] });
  await admin.write({ type: "page", title: "About" });
  await admin.write({ type: "page", title: "Contact" });
  await admin.write({ type: "project", title: "Harbour", slug: slugOf("Harbour"), body_json: EVERYTHING, fields: { ownPage: true } });
  await admin.settings("general", { title: "Paper Boats", tagline: "Small walks and slow bread" });
  await admin.send("PUT", "/menus/header", { items: [{ label: "Blog", url: "/blog" }, { label: "About", url: "/about" }] });
}

interface Wanted {
  id: string;
  selectors: string[];
  property: string;
  colour: string;
  hasFont: boolean;
}

/** Runs in the page: what each part's elements look like. An element that is in two parts may have the colour of either. */
function look({ wanted, font }: { wanted: Wanted[]; font: string }): { shown: string[]; faults: string[] } {
  const still = document.createElement("style");
  still.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
  document.head.append(still);
  const isSeen = (element: Element) => element.getClientRects().length > 0 && !element.closest(".visually-hidden, .cookie-notice");
  const valueOf = (element: Element, property: string) => getComputedStyle(element).getPropertyValue(property === "border-color" ? "border-top-color" : property);
  const shown = new Set<string>();
  const faults: string[] = [];
  for (const { id, selectors, property, colour, hasFont } of wanted) {
    for (const element of [...document.querySelectorAll(selectors.join(","))].filter(isSeen)) {
      const value = valueOf(element, property);
      const allowed = wanted.filter((one) => one.property === property && element.matches(one.selectors.join(","))).map((one) => one.colour);
      if (value === colour) shown.add(id);
      if (!allowed.includes(value)) faults.push(`${id}: ${element.tagName}.${element.className} has ${property} ${value}`);
      if (hasFont && !getComputedStyle(element).fontFamily.replaceAll('"', "").startsWith(font)) faults.push(`${id}: ${element.tagName}.${element.className} has the font ${getComputedStyle(element).fontFamily}`);
    }
  }
  still.remove();
  return { shown: [...shown], faults };
}

async function check(page: Page, address: (path: string) => string, theme: string, where: string): Promise<{ shown: Set<string>; faults: Set<string> }> {
  const { style } = themeFile(theme);
  const shown = new Set<string>();
  const faults = new Set<string>();
  for (const mode of palettesOf(themeFile(theme))) {
    await page.emulateMedia({ colorScheme: mode });
    const wanted = Object.entries(PARTS).flatMap(([id, part], place): Wanted[] =>
      style.parts[id] && !isState(part) ? [{ id, selectors: part.selectors, property: part.property, colour: rgb(colourOf(place, mode)), hasFont: Boolean(style.parts[id]!.type) }] : [],
    );
    for (const path of PAGES) {
      const answer = await page.goto(address(path));
      expect(answer?.status(), `${theme} ${where} ${path}`).toBe(200);
      const found = await page.evaluate(look, { wanted, font: FONT });
      found.shown.forEach((id) => shown.add(id));
      found.faults.forEach((fault) => faults.add(`${theme}, ${where}, ${mode}, ${path || "/"}: ${fault}`));
    }
  }
  return { shown, faults };
}

for (let group = 0; group < GROUPS; group += 1) {
  const some = THEMES.filter((_, index) => index % GROUPS === group);
  test(`every colour and font control works: ${some.join(", ")}`, async ({ site, admin, page, browser }) => {
    test.setTimeout(240_000);
    await writeSite(admin);
    const visitor = await browser.newPage();
    for (const theme of some) {
      const { defaultMode, accents, fonts, style } = themeFile(theme);
      const modes = palettesOf(themeFile(theme));
      const own = Object.entries(PARTS).filter(([id, part]) => style.parts[id] && !isState(part));
      const styles = {
        ...Object.fromEntries(modes.map((mode) => [mode, { palette: {}, parts: Object.fromEntries(own.map(([id]) => [id, { colour: colourOf(Object.keys(PARTS).indexOf(id), mode) }])) }])),
        type: Object.fromEntries(own.filter(([id]) => style.parts[id]!.type).map(([id]) => [id, { font: FONT }])),
      };
      const saved = await admin.send<{ appearance: object; sections: object[]; menus: object }>("GET", "/appearance");
      const appearance = { ...saved.appearance, theme, mode: modes.length > 1 ? "auto" : defaultMode, accent: accents[0], headingFont: fonts.heading[0], bodyFont: fonts.body[0], styles };
      const draft = crypto.randomUUID().replaceAll("-", "");
      const { revision } = await admin.send<{ revision: number }>("PUT", `/appearance/preview/${draft}`, { appearance, sections: saved.sections, menus: saved.menus });
      const preview = await check(page, (path) => `${site.origin}/ctrl/theme-preview/${theme}@${draft}.${revision}${path}`, theme, "preview");
      expect([...preview.faults]).toEqual([]);
      expect(await (await fetch(site.origin)).text(), "a draft is nobody else's").not.toContain(colourOf(0, modes[0]!));

      await admin.send("PUT", "/appearance", appearance);
      await visitorSees(site.origin, "/", `data-theme="${theme}"`);
      const published = await check(visitor, (path) => site.origin + path, theme, "published");
      expect([...published.faults]).toEqual([]);
      expect([...published.shown].sort(), `${theme}: the preview shows what the site does`).toEqual([...preview.shown].sort());
      const unseen = own.map(([id]) => id).filter((id) => !published.shown.has(id));
      expect(unseen.filter((id) => !(ELSEWHERE[theme] ?? ELSEWHERE.all!).includes(id)), `${theme}: parts none of these pages show`).toEqual([]);
    }
    // The browser is shared with the tests after this one, and WebKit slows down with every window left open.
    await visitor.close();
  });
}
