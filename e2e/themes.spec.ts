// Every bundled theme draws the same small site at phone, tablet and desktop widths. The checks measure what a person
// notices first when a theme breaks: no way to the menu, controls apart or out of line, separators with nothing before
// them, words run together, and pages wider than the screen.

import { existsSync, readdirSync } from "node:fs";
import { expect, type Page } from "playwright/test";
import { type Admin, test } from "./site";

const THEMES_FOLDER = new URL("../themes/", import.meta.url);
const THEMES = readdirSync(THEMES_FOLDER).filter((name) => existsSync(new URL(`${name}/templates`, THEMES_FOLDER))).sort();
// 640 is also a 1280 pixel window at 200% zoom.
const WIDTHS = [320, 375, 390, 640, 768, 900, 1024, 1280];
const PAGES = ["", "/walking-the-ridge", "/blog", "/everything-at-once", "/tide-tables", "/tag/walks", "/search"];
const GROUPS = 6;
/** A post with no picture, one word longer than a phone is wide in its title, and every kind of block. */
const LONG_TITLE = "Everything at once: Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft and what the ferries taught us about patience";
const text = (words: string, marks?: object[]) => ({ type: "text", text: words, ...(marks ? { marks } : {}) });
const paragraph = (...content: object[]) => ({ type: "paragraph", content });
const heading = (level: number, words: string) => ({ type: "heading", attrs: { level }, content: [text(words)] });
const LONG_ADDRESS = `https://example.com/${"a-very-long-path/".repeat(8)}`;
const EVERY_BLOCK = {
  type: "doc",
  content: [
    paragraph(text("Read "), text(LONG_ADDRESS, [{ type: "link", attrs: { href: LONG_ADDRESS } }]), text(" or "), text("const answer = await fetchEverythingAtOnce(withAVeryLongName);", [{ type: "code" }]), text(".")),
    ...["Before the tide", "On the water", "Before the tide"].flatMap((name) => [heading(2, name), heading(3, `${name}, in detail`), paragraph(text("Cold hands, clear light. ".repeat(12)))]),
    { type: "code_block", content: [text(`const line = "${"long ".repeat(60)}";`)] },
    { type: "blockquote", content: [paragraph(text("Wait for the second bell."))] },
    { type: "bullet_list", content: [{ type: "list_item", content: [paragraph(text("Bread"))] }, { type: "list_item", content: [paragraph(text("Rope"))] }] },
    { type: "table", content: ["table_header", "table_cell"].map((cell) => ({ type: "table_row", content: ["Harbour", "First ferry of the morning", "Last ferry of the evening", "Notes for walkers"].map((words) => ({ type: cell, content: [paragraph(text(words))] })) })) },
  ],
};
/** The mocks of these two put the site's name between the menu and the search. */
const NAME_IN_THE_MIDDLE = ["front-page", "iki"];

async function writeSite(admin: Admin, drawing: Page, coverColours = "#fff,#345"): Promise<void> {
  await drawing.setContent(`<body style="margin:0;background:linear-gradient(${coverColours})">`);
  const cover = await admin.upload("ridge.jpg", await drawing.screenshot({ type: "jpeg" }));
  for (const [title, category] of [["Walking the ridge", "Outdoors"], ["Bread for beginners", "Home"], ["Notes on slow mornings", null]]) {
    await admin.write({ type: "post", title: title!, excerpt: "Cold hands, clear light.", cover_media_id: cover, tags: ["Walks"], ...(category ? { category } : {}) });
  }
  await admin.write({ type: "post", title: LONG_TITLE, slug: "everything-at-once", tags: ["Walks", "Donaudampfschifffahrt"], body_json: JSON.stringify(EVERY_BLOCK) });
  await admin.write({ type: "project", title: "Tide tables", slug: "tide-tables", excerpt: "Times for the small harbours.", body_json: JSON.stringify(EVERY_BLOCK), fields: { ownPage: true } });
  await admin.settings("general", { title: "Paper Boats", tagline: "Small walks and slow bread" });
  await admin.send("PUT", "/menus/header", { items: [{ label: "Blog", url: "/blog" }, { label: "Walks", url: "/tag/walks" }] });
}

/** Runs in the page. Returns one line per fault. */
function faultsOnPage(nameInTheMiddle: boolean): string[] {
  const NEAR = 40;
  const LEVEL = 3;
  const faults: string[] = [];
  const isSeen = (element: Element) => {
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && getComputedStyle(element).visibility !== "hidden" && !element.closest("details:not([open]) > :not(summary)");
  };
  const mark = (element: Element, side: "::before" | "::after") => getComputedStyle(element, side).content.replace(/^"|"$/g, "").replace(/^(none|normal)$/, "");
  const linesOf = (element: Element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return [...range.getClientRects()];
  };

  if (document.documentElement.scrollWidth > innerWidth) faults.push("the page is wider than the screen");
  if (![...document.querySelectorAll("nav[aria-label=Main] a, details[class*=menu] > summary")].some(isSeen)) faults.push("no menu");

  const [first, second] = [...document.querySelectorAll("header .search-toggle, header details[class*=menu] > summary")].filter(isSeen).map((control) => control.getBoundingClientRect()).sort((one, other) => one.left - other.left);
  if (first && second) {
    if (!nameInTheMiddle && second.left - first.right > NEAR) faults.push("the search and the menu button are apart");
    if (Math.abs(first.top + first.height / 2 - second.top - second.height / 2) > LEVEL) faults.push("the search and the menu button are not level");
  }

  for (const element of document.querySelectorAll("body *")) {
    if (!element.parentElement || !isSeen(element)) continue;
    const shown = [...element.parentElement.childNodes].filter((node) => (node instanceof Element ? isSeen(node) : node.textContent!.trim()));
    if (/^\s*[,·•|]/.test(mark(element, "::before")) && shown[0] === element) faults.push(`a separator with nothing before it: ${element.className || element.tagName}`);
    const next = shown[shown.indexOf(element) + 1];
    if (!/meta|byline/.test(element.parentElement.className) || !(next instanceof Element)) continue;
    const [end, start] = [linesOf(element).at(-1), linesOf(next)[0]];
    const separated = mark(element, "::after") || mark(next, "::before") || /\s$/.test(element.textContent!) || /^[\s,]/.test(next.textContent!);
    if (end && start && !separated && Math.abs(end.top - start.top) < LEVEL && Math.abs(start.left - end.right) < 1) faults.push(`words run together: ${element.textContent}${next.textContent}`);
  }
  return [...new Set(faults)];
}

for (let group = 0; group < GROUPS; group++) {
  test(`every theme keeps its layout at every width, part ${group + 1}`, async ({ site, admin, page, context }) => {
    await writeSite(admin, await context.newPage());
    const found: string[] = [];
    for (const theme of THEMES.filter((_, index) => index % GROUPS === group)) {
      for (const path of PAGES) {
        const answer = await page.goto(`${site.origin}/ctrl/theme-preview/${theme}${path}`);
        expect(answer?.status(), `${theme}${path}`).toBe(200);
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          found.push(...(await page.evaluate(faultsOnPage, NAME_IN_THE_MIDDLE.includes(theme))).map((fault) => `${theme}${path || "/"} at ${width}: ${fault}`));
        }
      }
    }
    expect(found).toEqual([]);
  });
}

interface TextOverPhoto {
  name: string;
  color: string;
  needed: number;
  box: { x: number; y: number; width: number; height: number };
}

/** Waits until the page has its fonts and visible photos, and has been drawn at its new width. */
const settled = (page: Page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    // A photo that is hidden or off the screen loads only when it is shown, so waiting for it never ends.
    const isOnScreen = (photo: HTMLImageElement) => photo.checkVisibility() && photo.getBoundingClientRect().bottom > 0 && photo.getBoundingClientRect().top < innerHeight && photo.getBoundingClientRect().right > 0 && photo.getBoundingClientRect().left < innerWidth;
    const visible = [...document.images].filter(isOnScreen);
    await Promise.all(visible.map((photo) => photo.decode().catch(() => undefined)));
    await Promise.allSettled(document.getAnimations().filter((animation) => animation.timeline === document.timeline && animation.playState === "running" && animation.effect?.getComputedTiming().iterations !== Infinity).map((animation) => animation.finished));
    await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
  });

/** Runs in the page. Returns the lines of text that lie over a photo, with the contrast WCAG 2.2 AA asks of each. */
function textOverPhotos(): TextOverPhoto[] {
  /** Headings for screen readers only are one pixel in size, though their text measures as large as usual. */
  const isSeen = (element: Element) => !element.closest(".visually-hidden") && element.checkVisibility({ visibilityProperty: true }) && !element.closest("details:not([open]) > :not(summary)") && getComputedStyle(element).clipPath === "none";
  const photos = [...document.images].filter(isSeen).map((photo) => photo.getBoundingClientRect());
  const found: TextOverPhoto[] = [];
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const element = texts.currentNode.parentElement!;
    if (!texts.currentNode.textContent!.trim() || !isSeen(element)) continue;
    const range = document.createRange();
    range.selectNodeContents(texts.currentNode);
    const style = getComputedStyle(element);
    const size = parseFloat(style.fontSize);
    const isLarge = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    for (const line of range.getClientRects()) {
      const isWhole = line.width > 6 && line.top >= 0 && line.bottom < innerHeight && line.left >= 0 && line.right <= innerWidth;
      if (!isWhole || !photos.some((photo) => photo.left < line.right && photo.right > line.left && photo.top < line.bottom && photo.bottom > line.top)) continue;
      found.push({ name: `${element.className || element.tagName} “${texts.currentNode.textContent!.trim().slice(0, 30)}” ${style.color} ${Math.round(line.left)},${Math.round(line.top)}`, color: style.color, needed: isLarge ? 3 : 4.5, box: { x: line.left, y: line.top, width: line.width, height: line.height } });
    }
  }
  return found;
}

/** Runs in a blank page. Returns the texts whose background, in a picture of the page without its text, is too close in brightness. */
async function faintTexts({ picture, texts }: { picture: string; texts: TextOverPhoto[] }): Promise<string[]> {
  /** Edges of letters' boxes may touch a line or a corner; more than this share of the background counts. */
  const ALLOWED_SHARE = 0.1;
  const image = new Image();
  image.src = `data:image/png;base64,${picture}`;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
  const dot = new OffscreenCanvas(1, 1).getContext("2d")!;
  canvas.drawImage(image, 0, 0);
  const linear = (channel: number) => (channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4);
  const brightness = (pixels: Uint8ClampedArray, at: number) => 0.2126 * linear(pixels[at]!) + 0.7152 * linear(pixels[at + 1]!) + 0.0722 * linear(pixels[at + 2]!);
  return texts.flatMap(({ name, color, needed, box }) => {
    dot.clearRect(0, 0, 1, 1);
    dot.fillStyle = color;
    dot.fillRect(0, 0, 1, 1);
    const text = brightness(dot.getImageData(0, 0, 1, 1).data, 0);
    const { data } = canvas.getImageData(box.x, box.y, Math.max(1, box.width), Math.max(1, box.height));
    let faint = 0;
    for (let at = 0; at < data.length; at += 4) {
      const behind = brightness(data, at);
      if ((Math.max(text, behind) + 0.05) / (Math.min(text, behind) + 0.05) < needed) faint++;
    }
    return faint / (data.length / 4) > ALLOWED_SHARE ? [name] : [];
  });
}

for (let group = 0; group < GROUPS; group++) {
  test(`text over a pale photo is readable in every theme, part ${group + 1}`, async ({ site, admin, page, context, browserName }) => {
    test.skip(browserName !== "chromium", "The shades are the same in every browser, so one measures them.");
    const helper = await context.newPage();
    await writeSite(admin, helper, "#fff,#f1e6da");
    await helper.goto("about:blank");
    const found: string[] = [];
    for (const theme of THEMES.filter((_, index) => index % GROUPS === group)) {
      for (const path of PAGES) {
        await page.goto(`${site.origin}/ctrl/theme-preview/${theme}${path}`);
        for (const width of [390, 768, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          await settled(page);
          const texts = await page.evaluate(textOverPhotos);
          if (texts.length === 0) continue;
          await page.evaluate(() => {
            const withoutText = new CSSStyleSheet();
            withoutText.replaceSync("*, *::before, *::after { color: transparent !important; transition: none !important; } svg { opacity: 0 !important; }");
            document.adoptedStyleSheets = [...document.adoptedStyleSheets, withoutText];
          });
          const picture = (await page.screenshot()).toString("base64");
          await page.evaluate(() => void (document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1)));
          found.push(...(await helper.evaluate(faintTexts, { picture, texts })).map((name) => `${theme}${path || "/"} at ${width}: ${name}`));
        }
      }
    }
    expect([...new Set(found)]).toEqual([]);
  });
}
