import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, test, toast, visit, visitorDoesNotSee, visitorSees } from "./site";

interface ThemeManifest {
  defaultMode: string;
  accents: string[];
  fonts: { heading: string[]; body: string[] };
  layouts: { id: string }[];
}

// Read from the files: Node imports JSON only with an attribute that themes/manifests.ts does not need for the Worker.
const themesFolder = new URL("../themes/", import.meta.url);
const names = readdirSync(themesFolder).filter((name) => existsSync(new URL(`${name}/templates`, themesFolder)));
const manifestOf = (theme: string) => JSON.parse(readFileSync(new URL(`${theme}/theme.json`, themesFolder), "utf8")) as ThemeManifest;

const themeOf = async (origin: string) => /data-theme="([^"]+)"/.exec(await visit(origin, "/"))?.[1];

test("home page blocks are removed and put in another order", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  await admin.settings("general", { intro: "A word of welcome." });
  await admin.settings("reading", { home: [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }] });
  await visitorSees(site.origin, "/", /A word of welcome\.[\s\S]*Bread/);
  await page.goto(`${site.origin}/ctrl/settings/reading`);
  await page.getByRole("button", { name: /^Move Intro/ }).focus();
  for (const key of ["Space", "ArrowDown", "Space"]) await page.keyboard.press(key);
  await page.getByRole("button", { name: "Save changes" }).click();
  await visitorSees(site.origin, "/", /<main[\s\S]*Bread[\s\S]*A word of welcome\./);
  await page.getByRole("button", { name: "Remove Intro" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(async () => (await visit(site.origin, "/")).replace(/<head[\s\S]*<\/head>/, "")).not.toContain("A word of welcome.");
});

test("the home page switches to the latest posts, a page, and back", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  await admin.write({ type: "page", title: "Welcome in", text: "Come in and sit down." });
  await page.goto(`${site.origin}/ctrl/settings/reading`);
  await page.getByRole("radio", { name: /^A static page/ }).check({ force: true });
  await page.getByRole("combobox", { name: "Page", exact: true }).selectOption({ label: "Welcome in" });
  await page.getByRole("button", { name: "Save changes" }).click();
  await visitorSees(site.origin, "/", "Come in and sit down.");
  await page.getByRole("radio", { name: /^Your latest posts/ }).check({ force: true });
  await page.getByRole("button", { name: "Save changes" }).click();
  await visitorDoesNotSee(site.origin, "/", "Come in and sit down.");
  await visitorSees(site.origin, "/", "Bread");
});

test("a menu item is added, moved and removed", async ({ site, admin, page }) => {
  await admin.send("PUT", "/menus/header", { items: [{ label: "Home", url: "/" }, { label: "Writing", url: "/blog" }] });
  await visitorSees(site.origin, "/blog", /<nav[\s\S]*Home[\s\S]*Writing/);
  await page.goto(`${site.origin}/ctrl/appearance/menus`);
  await page.getByRole("button", { name: "Move Writing up" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await visitorSees(site.origin, "/blog", /<nav[\s\S]*Writing[\s\S]*Home/);
  await page.getByRole("button", { name: /^Remove Writing/ }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await visitorDoesNotSee(site.origin, "/", ">Writing<");
});

test("a colour change reaches the site when it is saved, not before", async ({ site, page, admin }) => {
  await page.goto(`${admin.origin}/ctrl/appearance/style`);
  await page.getByRole("radio", { name: "Green" }).check({ force: true });
  const accentNow = async () => {
    const sheets = [...(await visit(site.origin, "/")).matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => match[1]!);
    return /--accent:(#[0-9a-f]{6})/i.exec((await Promise.all(sheets.map((sheet) => visit(site.origin, sheet)))).join("\n"))?.[1];
  };
  const before = await accentNow();
  expect(before).toBeTruthy();
  expect(await accentNow()).toBe(before);
  await page.getByRole("button", { name: "Save changes" }).first().click();
  await expect.poll(accentNow).not.toBe(before);
});

test("the preview shows unsaved choices and the site keeps its own", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  await page.goto(`${site.origin}/ctrl/appearance/style`);
  await page.getByRole("radio", { name: "Dark" }).check({ force: true });
  await page.getByRole("link", { name: "Themes" }).click();
  await page.getByRole("link", { name: "Preview Minimal" }).click();
  await expect(page.frameLocator("iframe").locator("html")).toHaveAttribute("data-mode", "dark");
  expect(await visit(site.origin, "/")).not.toContain('data-mode="dark"');
});

test("going from one theme to another and back brings the first one's settings back", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  await page.goto(`${site.origin}/ctrl/appearance/style`);
  await page.getByRole("radio", { name: "Green" }).check({ force: true });
  await page.getByRole("button", { name: "Save changes" }).first().click();
  const stored = async () => (await admin.send<{ settings: { appearance: Record<string, unknown> } }>("GET", "/settings")).settings.appearance;
  await expect.poll(async () => (await stored()).accent).not.toBe(manifestOf("minimal").accents[0]);
  const first = await stored();
  const use = async (label: string) => {
    await page.goto(`${site.origin}/ctrl/appearance`);
    await page.getByRole("button", { name: `Use this theme: ${label}` }).click();
    await page.locator(".ap-save-bar").getByRole("button", { name: "Save changes" }).click();
    await toast(page, `Your site now uses ${label}.`);
  };
  await use("Night");
  expect((await stored()).accent).not.toBe(first.accent);
  await expect.poll(() => themeOf(site.origin)).not.toBe("minimal");
  await use("Minimal");
  expect(await stored()).toEqual(first);
});

// What only a browser can tell: that each layout of each theme fits its screen and shows its pictures. Which details a
// layout leaves out is tested one by one in test/layout-switches.test.ts.
const GROUPS = 6;
for (let group = 0; group < GROUPS; group++) {
  const some = names.filter((_, at) => at % GROUPS === group);
  test(`every layout fits a phone and a desktop: ${some.join(", ")}`, async ({ site, admin, page, context }) => {
    const drawing = await context.newPage();
    await drawing.setContent('<body style="margin:0;background:linear-gradient(teal,wheat)">');
    const cover = await admin.upload("cover.jpg", await drawing.screenshot({ type: "jpeg" }));
    await drawing.close();
    for (const title of ["Notes on slow mornings", "Walking the ridge", "Bread for beginners"]) await admin.write({ type: "post", title, excerpt: `${title}, and what came after.`, cover_media_id: cover });
    for (const theme of some) {
      const manifest = manifestOf(theme);
      const { settings } = await admin.send<{ settings: { appearance: object; reading: { sections: object[] } } }>("GET", "/settings");
      await admin.send("PUT", "/settings/appearance", { ...settings.appearance, theme, mode: manifest.defaultMode, accent: manifest.accents[0], headingFont: manifest.fonts.heading[0], bodyFont: manifest.fonts.body[0] });
      for (const layout of manifest.layouts) {
        const { settings: now } = await admin.send<{ settings: { reading: { sections: object[] } } }>("GET", "/settings");
        await admin.settings("reading", { sections: now.reading.sections.map((section) => ({ ...section, layout: layout.id, layoutOptions: {} })) });
        for (const width of [320, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          for (const path of ["/blog", "/bread-for-beginners"]) {
            const at = `${theme} ${layout.id} ${path} ${width}`;
            expect((await page.goto(site.origin + path))?.status(), at).toBe(200);
            await page.evaluate(() => document.querySelectorAll("img").forEach((image) => (image.loading = "eager")));
            await page.waitForFunction(() => [...document.images].every((image) => image.complete));
            const seen = await page.evaluate(() => ({ sideways: document.documentElement.scrollWidth - innerWidth, broken: [...document.images].filter((image) => image.naturalWidth === 0).map((image) => image.src), headings: document.querySelectorAll("h1").length }));
            expect(seen, at).toEqual({ sideways: expect.any(Number), broken: [], headings: 1 });
            expect(seen.sideways, `${at} scrolls sideways`).toBeLessThanOrEqual(0);
          }
        }
      }
    }
  });
}
