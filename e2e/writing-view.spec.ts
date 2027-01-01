import { expect, test, visitorDoesNotSee, visitorSees } from "./site";

test("signed-in writers can open the editor from the site without leaking drafts or controls to readers", async ({ site, admin, page, browser }) => {
  const id = await admin.write({ type: "post", title: "The morning ferry", text: "We left the harbour." });
  const path = "/the-morning-ferry";
  await visitorSees(site.origin, path, "We left the harbour.");
  const reader = await browser.newPage();
  try {
    const result = await page.goto(site.origin + path);
    expect(result?.headers()["cache-control"]).toContain("no-store");
    await page.getByRole("navigation", { name: "Writing" }).getByText("Edit").click();
    await page.waitForURL(`**/posts/${id}?view=site`);
    await expect(page.locator(".ed-article.ed-themed")).toBeVisible();
    const body = page.getByRole("textbox", { name: "Post text" });
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" A new ending.");
    await expect(body).toContainText("A new ending.");
    await expect(page.getByRole("status").filter({ hasText: /^Saved/ })).toBeVisible();
    await reader.goto(site.origin + path);
    await expect(reader.locator("#kaku-writing")).toHaveCount(0);
    await visitorDoesNotSee(site.origin, path, "A new ending.");
    await page.reload();
    await expect(body).toContainText("A new ending.");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(site.origin + path);
  } finally { await reader.close(); }
});

test("the single editor uses the public article type and width at phone and desktop sizes", async ({ admin, site, page, browser }) => {
  const id = await admin.write({ type: "post", title: "First light", text: "Early on the river" });
  const reader = await browser.newPage();
  try {
    await visitorSees(site.origin, "/first-light", "Early on the river");
    await reader.goto(site.origin + "/first-light");
    await page.goto(site.origin + "/ctrl/posts/" + id);
    await expect(page.locator(".ed-article.ed-themed")).toBeVisible();
    await expect(page.getByRole("button", { name: /Edit in site|Writing view/ })).toHaveCount(0);
    await expect(page.locator('[contenteditable="true"].ed-prose')).toHaveCount(1);
    for (const width of [390, 1280]) {
      for (const tab of [reader, page]) await tab.setViewportSize({ width, height: 844 });
      for (const [editor, published] of [[".ed-title", "main h1"], [".ed-prose p", "main .prose p"]] as const) {
        const original = reader.locator(published).first();
        const field = page.locator(editor).first();
        for (const prop of ["font-family", "font-size", "line-height", "font-weight", "color"]) {
          await expect(field).toHaveCSS(prop, await original.evaluate((el, key) => getComputedStyle(el).getPropertyValue(key), prop));
        }
      }
      const column = await reader.locator("main .prose p").first().evaluate(el => el.clientWidth);
      await expect.poll(() => page.locator(".ed-prose").evaluate(el => el.clientWidth)).toBe(column);
    }
  } finally { await reader.close(); }
});
