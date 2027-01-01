// The bar of try.getkaku.org is on every admin page of a playground. It must never lie over the buttons the admin keeps
// at the bottom of the window. The bar is put on an ordinary site here, with the playground's own stylesheet.

import { readFileSync } from "node:fs";
import type { Page } from "playwright/test";
import { expect, test } from "./site";

// The admin's policy refuses a style a test adds.
test.use({ bypassCSP: true });

const STYLES = readFileSync(new URL("../playground/assets/_playground/bar.css", import.meta.url), "utf8");
const WIDTHS = [390, 820, 1280];

const addBar = async (page: Page) => {
  await page.addStyleTag({ content: STYLES });
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div class="pg-bar"><span class="pg-text">Playground · 30 min left</span><a class="pg-get" href="#">Get Kaku</a></div>'));
};

/** Playwright's trial click fails when anything else would get the click. */
const canPress = (page: Page, within: string, name: string) => page.locator(within).getByRole("button", { name, exact: true }).click({ trial: true, timeout: 3_000 });

for (const width of WIDTHS) {
  test(`the playground bar leaves the buttons at the bottom free, ${width} wide`, async ({ admin, page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${admin.origin}/ctrl/appearance`);
    await addBar(page);
    await expect(page.locator(".pg-bar")).toBeVisible();
    await page.getByRole("article", { name: "Desk theme", exact: true }).getByRole("button", { name: "Use this theme" }).click();
    await canPress(page, ".ap-save-bar", "Save changes");
    await canPress(page, ".ap-save-bar", "Undo");

    await page.goto(`${admin.origin}/ctrl/appearance/style`);
    await addBar(page);
    await page.getByRole("button", { name: /^Accent/ }).click();
    await page.locator(".st-grid").getByLabel("Hex colour").fill("#0F766E");
    await canPress(page, width <= 900 ? ".st-phone-bar" : ".page-actions", "Save changes");
    await page.getByRole("button", { name: "Import palette", exact: true }).click();
    await canPress(page, ".st-panel-foot", "Cancel");

    await page.goto(`${admin.origin}/ctrl/posts/new`);
    await addBar(page);
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("A post");
    await expect(page.locator(".pg-bar")).toHaveCSS("position", "static");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.locator(".ed-pub-main").click({ trial: true, timeout: 3_000 });
    if (width > 760) await expect(page.locator(".pg-bar")).toHaveCSS("position", "static");
    else await expect(page.locator(".pg-bar")).toBeHidden();
  });
}
