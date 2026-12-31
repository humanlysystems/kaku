import { expect, test, visitorDoesNotSee, visitorSees } from "./site";

test("signed-in writers can edit in the site without leaking drafts or controls to readers", async ({ site, admin, page, browser }) => {
  const id = await admin.write({ type: "post", title: "The morning ferry", text: "We left the harbour." });
  const path = "/the-morning-ferry";
  await visitorSees(site.origin, path, "We left the harbour.");
  const reader = await browser.newPage();
  try {
    const result = await page.goto(site.origin + path);
    expect(result?.headers()["cache-control"]).toContain("no-store");
    await page.getByRole("navigation", { name: "Writing" }).getByText("Edit").click();
    await page.waitForURL(`**/posts/${id}?view=site`);
    await expect(page.getByRole("button", { name: "Writing view" })).toBeVisible();
    const body = page.getByRole("textbox", { name: "Post text" });
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" A new ending.");
    await expect(body).toContainText("A new ending.");
    await page.getByRole("button", { name: "Writing view" }).click();
    await expect(body).toContainText("A new ending.");
    await expect(page.getByRole("status").filter({ hasText: /^Saved/ })).toBeVisible();
    await reader.goto(site.origin + path);
    await expect(reader.locator("#kaku-writing")).toHaveCount(0);
    await visitorDoesNotSee(site.origin, path, "A new ending.");
    await page.reload();
    await expect(body).toContainText("A new ending.");
  } finally { await reader.close(); }
});

test("website type is optional and site view can be used on a phone", async ({ admin, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(admin.origin + "/ctrl/posts/new");
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("First light");
  await page.locator(".ed-more-wrap button").first().click();
  await page.getByText("Use website typography").click();
  await expect.poll(() => title.evaluate((el) => el.style.fontFamily)).not.toBe("");
  await page.getByText("Edit in site", { exact: true }).click();
  await expect(page.getByText("Writing view", { exact: true })).toBeVisible();
  await title.fill("Second light");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByText("Writing view", { exact: true }).click();
  await expect(title).toHaveValue("Second light");
});
