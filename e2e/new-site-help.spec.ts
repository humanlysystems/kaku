// The theme's own home page in Settings, whether a project is on the site, and the first-run guide (home-projects-guide mockup).

import { expect, rowAction, test, toast, visitorGets, visitorSees } from "./site";

const WORK = { path: "/work", name: "Work", description: "", type: "project", layout: "grid", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };

test("the theme's own home page replaces the owner's, with Undo, once it is saved", async ({ site, admin, page }) => {
  const { settings } = await admin.send<{ settings: { reading: { sections: object[] } } }>("GET", "/settings");
  await admin.settings("reading", { sections: [...settings.reading.sections, WORK], home: [{ kind: "latest", section: "/blog", count: 5 }] });
  await admin.write({ type: "project", title: "Harbour map", fields: { status: "active", line: "Drawn by hand" } });
  await page.goto(`${site.origin}/ctrl/settings/reading`);
  const row = page.locator(".set-theme-home");
  await expect(row).toContainText("Minimal’s own home pageIntro, Latest from Blog, Projects");
  await row.getByRole("button", { name: "Use it" }).click();
  await expect(row).toBeHidden();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator(".sort-row")).toHaveCount(1);
  await expect(row.getByRole("button", { name: "Use it" })).toBeFocused();
  await row.getByRole("button", { name: "Use it" }).press("Enter");
  await expect(page.locator(".sort-row")).toHaveCount(3);
  await page.getByRole("button", { name: "Save changes" }).click();
  await visitorSees(site.origin, "/", "Harbour map");
});

test("a draft project says it is not on the site, and is published from its menu", async ({ site, admin, page }) => {
  await admin.write({ type: "project", title: "Paper boats", publish: false, fields: { ownPage: true, status: "paused", line: "Folded" } });
  await page.goto(`${site.origin}/ctrl/projects`);
  const card = page.locator(".lists-project", { hasText: "Paper boats" });
  await expect(card).toContainText("Draft, not on your site");
  await rowAction(page, "Paper boats", "Publish");
  await toast(page, "Published.");
  await expect(card.locator(".lists-project-live")).toHaveText("Published");
  await expect(card.locator(".pill")).toHaveText("Paused");
  await visitorGets(site.origin, "/paper-boats", 200);
});

test("the first-run guide ticks what has happened, and goes when it is all done", async ({ site, admin, page }) => {
  await page.goto(`${site.origin}/ctrl/`);
  const guide = page.getByRole("region", { name: /Set up your site/ });
  const before = Number(/(\d) of 4 done/.exec(await guide.innerText())![1]);
  await admin.settings("general", { title: "Paper Boats" });
  await guide.getByRole("link", { name: "See themes" }).click();
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
  await admin.settings("appearance", {});
  await admin.write({ type: "post", title: "First post" });
  await page.goto(`${site.origin}/ctrl/`);
  await expect(guide).toContainText("3 of 4 done");
  expect(before).toBeLessThan(3);
  await expect(guide.getByRole("link")).toHaveText(["Write the page"]);
  await admin.write({ type: "page", title: "Me" });
  await page.reload();
  await toast(page, "Your site is set up.");
  await expect(guide).toHaveCount(0);
});

test("the first-run guide can be hidden, and stays hidden", async ({ site, admin, page }) => {
  expect(admin).toBeTruthy();
  await page.goto(`${site.origin}/ctrl/`);
  const guide = page.getByRole("region", { name: /Set up your site/ });
  const saved = () => page.waitForResponse((answer) => answer.url().endsWith("/dashboard/guide") && answer.request().method() === "PUT");
  await expect(guide).toBeVisible();
  let stored = saved();
  await guide.getByRole("button", { name: "Hide this" }).click();
  await stored;
  stored = saved();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(guide).toBeVisible();
  await stored;
  stored = saved();
  await guide.getByRole("button", { name: "Hide this" }).click();
  await stored;
  await page.reload();
  await expect(page.getByRole("region", { name: "At a glance" })).toBeVisible();
  await expect(guide).toHaveCount(0);
});
