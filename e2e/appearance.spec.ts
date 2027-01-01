import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { Browser, Page } from "playwright/test";
import { expect, expectTheme, test, toast, visit, visitorDoesNotSee, visitorSees } from "./site";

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

const READ_BEFORE = ["/", "/blog", "/bread", "/search?q=bread"];
const etagOf = async (visitor: Page, address: string) => (await visitor.request.get(address)).headers().etag ?? "";

/** Someone signed out, in a browser of their own, who has read these pages before anything changes. */
async function visitorWhoReadTheSite(browser: Browser, origin: string): Promise<{ visitor: Page; etags: Map<string, string>; close: () => Promise<void> }> {
  const context = await browser.newContext();
  const visitor = await context.newPage();
  const etags = new Map<string, string>();
  for (const path of READ_BEFORE) {
    await visitor.goto(origin + path);
    etags.set(path, await etagOf(visitor, origin + path));
  }
  return { visitor, etags, close: () => context.close() };
}

/** Presses Use this theme on a card, saves, and waits until the admin says visitors get it. */
async function useTheme(page: Page, origin: string, label: string, card = `${label} theme`): Promise<void> {
  await page.goto(`${origin}/ctrl/appearance`);
  await page.getByRole("article", { name: card, exact: true }).getByRole("button", { name: "Use this theme" }).click();
  await page.locator(".ap-save-bar").getByRole("button", { name: "Save changes" }).click();
  await toast(page, `Your site now uses ${label}.`);
}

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
  await page.locator('.st-grid [data-swatch="accent"]').click();
  await page.getByRole("button", { name: "Green", exact: true }).click();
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
  await page.getByRole("radio", { name: "Dark", exact: true }).check({ force: true });
  await page.getByRole("link", { name: "Themes" }).click();
  await page.getByRole("link", { name: "Preview Minimal" }).click();
  await expect(page.frameLocator("iframe").locator("html")).toHaveAttribute("data-mode", "dark");
  expect(await visit(site.origin, "/")).not.toContain('data-mode="dark"');
});

test("two tabs each preview their own unsaved changes, and a quick walk through themes ends on the last one", async ({ site, admin, page, context }) => {
  await admin.write({ type: "post", title: "Bread" });
  const second = await context.newPage();
  const footers = [[page, "Footer of the first tab"], [second, "Footer of the second tab"]] as const;
  for (const [tab, footer] of footers) {
    await tab.goto(`${site.origin}/ctrl/appearance/menus`);
    await tab.getByLabel("Footer text").fill(footer);
    await tab.getByRole("link", { name: "Themes" }).click();
    await tab.getByRole("link", { name: "Preview Minimal" }).click();
    await expect(tab.frameLocator(".tp-frame").getByText(footer)).toBeVisible();
  }
  // The first tab's preview is asked for again after the second tab sent its own.
  await page.locator(".tp-page").selectOption("/blog");
  await expect(page.frameLocator(".tp-frame").getByText("Footer of the first tab")).toBeVisible();

  // The first theme's page is still on its way when the next is chosen, and must not land in the last one's frame.
  await page.route("**/theme-preview/night*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.continue().catch(() => undefined);
  });
  for (const label of ["Night", "Satori", "Iki"]) {
    await page.getByRole("link", { name: "Back to Appearance" }).click();
    await page.getByRole("link", { name: "Preview " + label, exact: true }).click();
  }
  const shown = () => page.frameLocator(".tp-frame").locator("html").getAttribute("data-theme");
  await expect.poll(shown).toBe("iki");
  await page.waitForTimeout(900);
  expect(await shown()).toBe("iki");
  await expect(page.locator(".tp-title")).toHaveText("Iki preview");
  await page.goBack();
  await expect(page.getByRole("link", { name: "Preview Iki" })).toBeVisible();
});

for (const width of [1280, 390]) {
  test.describe(`theme toolbar at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width === 390, isMobile: width === 390 });

    test("footer credit opens a new tab and can be hidden without losing the footer", async ({ page, admin, browser }, info) => {
      await admin.write({ type: "post", title: "A quiet morning" });
      await visitorSees(admin.origin, "/", "Built with Kaku");
      const reader = await browser.newPage({ viewport: { width, height: 844 }, isMobile: width === 390, hasTouch: width === 390 });
      try {
        for (const who of [reader, page]) {
          const context = who.context();
          await context.route("https://getkaku.org/**", route => route.fulfill({ contentType: "text/html", body: "Kaku" }));
          await who.goto(admin.origin + "/");
          const credit = who.getByRole("link", { name: "Built with Kaku", exact: true });
          await expect(credit).toHaveAttribute("href", "https://getkaku.org/");
          const tools = who.locator("#kaku-writing");
          if (who === page) {
            await expect(tools).toBeVisible();
            await who.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
            await expect.poll(() => credit.evaluate(link =>
              document.getElementById("kaku-writing")!.getBoundingClientRect().top - link.getBoundingClientRect().bottom
            )).toBeGreaterThanOrEqual(8);
          } else {
            await expect(tools).toHaveCount(0);
            await expect(who.locator('link[href^="/_kaku/writing.css"]')).toHaveCount(0);
          }
          await who.screenshot({ path: info.outputPath(who === page ? "writer-footer.png" : "footer.png") });
          const [tab] = await Promise.all([
            context.waitForEvent("page"),
            width === 390 ? credit.tap() : credit.click(),
          ]);
          await expect(tab).toHaveURL("https://getkaku.org/");
          await expect(tab.locator("body")).toHaveText("Kaku");
          expect(await tab.evaluate(() => window.opener === null)).toBe(true);
          await expect(who).toHaveURL(admin.origin + "/");
          await tab.close();
        }
      } finally {
        await reader.close();
      }

      await page.goto(admin.origin + "/ctrl/appearance/menus");
      const toggle = page.getByRole("switch", { name: /Built with Kaku/ });
      await expect(toggle).toBeChecked();
      await page.locator(".ap-footer-text").fill("Words and photos");
      await page.getByText("Show “Built with Kaku”", { exact: true }).click();
      await page.getByRole("button", { name: "Save changes" }).click();
      await visitorSees(admin.origin, "/", "Words and photos");
      await visitorDoesNotSee(admin.origin, "/", "Built with Kaku");
      await page.reload();
      await expect(toggle).not.toBeChecked();
      await page.getByText("Show “Built with Kaku”", { exact: true }).click();
      await page.getByRole("button", { name: "Save changes" }).click();
      await visitorSees(admin.origin, "/", "Built with Kaku");
      await visitorSees(admin.origin, "/", "Words and photos");
    });

    test("one row keeps the selected theme, page, size and action in view", async ({ page, admin }, info) => {
      await admin.write({ type: "post", title: "On the last train home" });
      await page.goto(admin.origin + "/ctrl/appearance/preview/index");
      const bar = page.getByRole("banner", { name: "Theme preview" });
      const picker = bar.getByRole("combobox", { name: "Page" });
      const phone = bar.getByRole("button", { name: "Phone" });
      const desktop = bar.getByRole("button", { name: "Desktop" });
      const action = bar.getByRole("button", { name: "Use theme" });
      const back = bar.getByRole("link", { name: "Back to Appearance" });
      const frame = page.frameLocator(".tp-frame").locator("html");
      await expect(frame).toHaveAttribute("data-theme", "index");
      await expect(bar.getByRole("link")).toHaveCount(1);
      await expect(bar.locator(".tp-title")).toHaveText("Index preview");
      await expect(action).toBeVisible();
      const check = async (size: number) => {
        await page.setViewportSize({ width: size, height: 844 });
        await expect(bar).toHaveCSS("height", size <= 720 ? "54px" : "60px");
        await expect.poll(() => bar.evaluate(el => {
          const bounds = el.getBoundingClientRect();
          const items = [...el.querySelectorAll("a, strong, select, button, .tp-active")].map(item => item.getBoundingClientRect());
          return el.scrollWidth <= el.clientWidth && items.every((rect, i) =>
            rect.left >= (items[i - 1]?.right ?? 0) && rect.right <= innerWidth && rect.top >= bounds.top && rect.bottom <= bounds.bottom);
        })).toBe(true);
      };
      await check(width);
      await page.screenshot({ path: info.outputPath("index.png") });
      await picker.selectOption("/blog");
      if (width === 390) await phone.tap();
      else await phone.click();
      await expect(phone).toHaveAttribute("aria-pressed", "true");
      await expect(page).toHaveURL(/page=%2Fblog&screen=phone/);
      await page.reload();
      await expect(picker).toHaveValue("/blog");
      await expect(phone).toHaveAttribute("aria-pressed", "true");
      await expect(frame).toHaveAttribute("data-theme", "index");
      await expect(action).toBeVisible();
      await expect(page.locator(".tp-frame")).toHaveCSS("width", Math.min(390, width - 32) + "px");
      await page.screenshot({ path: info.outputPath("phone.png") });
      await desktop.click();
      await expect(desktop).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".tp-frame")).toHaveCSS("width", width + "px");
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      for (const size of [320, 375, 720, 721, 1024, width]) await check(size);
      await page.screenshot({ path: info.outputPath("dark.png") });
      await back.click();
      await expect(page).toHaveURL(admin.origin + "/ctrl/appearance");
      await page.getByRole("link", { name: "Preview Minimal" }).click();
      await expect(bar.getByText("Active", { exact: true })).toBeVisible();
      await expect(action).toHaveCount(0);
      await check(320);
    });
  });
}

test("a theme is drawn ahead of its save from its preview, from Use in the preview and from its card", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  const sent: { theme: string; chosen: boolean }[] = [];
  page.on("request", (request) => {
    if (request.method() !== "PUT" || !request.url().includes("/appearance/preview/")) return;
    const { appearance, chosen } = request.postDataJSON() as { appearance: { theme: string }; chosen: boolean };
    sent.push({ theme: appearance.theme, chosen });
  });
  await page.goto(`${site.origin}/ctrl/appearance`);
  // Nothing is changed yet, so the frame shows the theme as saved and the look goes along only to be drawn.
  await page.getByRole("article", { name: "Night theme", exact: true }).getByRole("link", { name: "Preview Night" }).click();
  await expect(page.frameLocator(".tp-frame").locator("html")).toHaveAttribute("data-theme", "night");
  expect(await page.locator(".tp-frame").getAttribute("src")).toMatch(/\/theme-preview\/night$/);
  await expect.poll(() => sent).toEqual([{ theme: "night", chosen: false }]);
  await page.getByRole("button", { name: "Use theme" }).click();
  await expect(page.locator(".ap-save-bar")).toContainText("Night is not saved yet");
  await expect.poll(() => sent.slice(1)).toEqual([{ theme: "night", chosen: true }]);
  await page.getByRole("article", { name: "Journal theme", exact: true }).getByRole("button", { name: "Use this theme" }).click();
  await expect.poll(() => sent.slice(2)).toEqual([{ theme: "journal", chosen: true }]);
});

test("going from one theme to another and back brings the first one's settings back", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  await page.goto(`${site.origin}/ctrl/appearance/style`);
  await page.locator('.st-grid [data-swatch="accent"]').click();
  await page.getByRole("button", { name: "Green", exact: true }).click();
  await page.getByRole("button", { name: "Save changes" }).first().click();
  const stored = async () => (await admin.send<{ settings: { appearance: Record<string, unknown> } }>("GET", "/settings")).settings.appearance;
  await expect.poll(async () => (await stored()).accent).not.toBe(manifestOf("minimal").accents[0]);
  const first = await stored();
  await useTheme(page, site.origin, "Night");
  expect((await stored()).accent).not.toBe(first.accent);
  await useTheme(page, site.origin, "Minimal");
  expect(await stored()).toEqual(first);
});

test("a visitor who read the site before gets each theme as soon as the admin says it is on", async ({ site, admin, page, browser }) => {
  await admin.write({ type: "post", title: "Bread" });
  await visitorSees(site.origin, "/bread", "Bread");
  const { visitor, etags, close } = await visitorWhoReadTheSite(browser, site.origin);
  const starter = await admin.send<{ version: { id: string; key: string } }>("POST", "/appearance/themes/check?filename=starter.zip", readFileSync(new URL("../public/_kaku/starter-theme.zip", import.meta.url)), { "Content-Type": "application/octet-stream" });
  await admin.send("POST", `/appearance/themes/versions/${starter.version.id}/install`, {});

  const looks = [await expectTheme(visitor, "minimal")];
  // Nothing here waits for the site or asks twice: the first answer after the message has to be right.
  for (const [label, theme, card] of [["Night", "night"], ["Minimal", "minimal"], ["Dashline", "dashline"], ["Minimal", starter.version.key, "Minimal theme, uploaded"]] as const) {
    await useTheme(page, site.origin, label, card);
    for (const path of READ_BEFORE) {
      const known = await visitor.request.get(site.origin + path, { headers: { "If-None-Match": etags.get(path)! } });
      expect(known.status(), `${path} in ${theme}, asked for with the ETag of the theme before`).toBe(200);
      etags.set(path, known.headers().etag ?? "");
      await visitor.goto(site.origin + path);
      const look = await expectTheme(visitor, theme);
      if (path === "/") looks.push(look);
    }
    await visitor.reload();
    await expectTheme(visitor, theme);
  }
  const [first, night, back, dashline] = looks;
  expect(back).toEqual(first);
  expect(night!.ground).not.toBe(first!.ground);
  expect(dashline).not.toEqual(first);
  await close();
});

test("a page of the theme before, or with its stylesheet, does not pass for a switched one", async ({ site, admin, page, browser }) => {
  await admin.write({ type: "post", title: "Bread" });
  await visitorSees(site.origin, "/bread", "Bread");
  const { visitor, close } = await visitorWhoReadTheSite(browser, site.origin);
  const home = `${site.origin}/`;
  const sheetOf = (html: string) => /<link rel="stylesheet" href="([^"]+)"/.exec(html)![1]!;
  const earlier = await visit(site.origin, "/");
  const earlierStyles = await visit(site.origin, sheetOf(earlier));
  await useTheme(page, site.origin, "Night");

  await visitor.route(home, (route) => route.fulfill({ contentType: "text/html", body: earlier }));
  await visitor.goto(home);
  await expect(expectTheme(visitor, "night")).rejects.toThrow(/minimal/);
  await visitor.unroute(home);

  const sheet = site.origin + sheetOf(await visit(site.origin, "/"));
  await visitor.route(sheet, (route) => route.fulfill({ contentType: "text/css", body: earlierStyles }));
  await visitor.goto(home);
  await expect(expectTheme(visitor, "night")).rejects.toThrow(/minimal/);
  await visitor.route(sheet, (route) => route.fulfill({ status: 404, body: "" }));
  await visitor.goto(home);
  await expect(expectTheme(visitor, "night")).rejects.toThrow(/none/);
  await close();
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
