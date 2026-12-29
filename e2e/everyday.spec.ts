// What a site from an earlier Kaku, and changes made over time, ask of its owner (everyday mockups): older pictures to
// check, menu links that lead nowhere now, what Make live changes, and items an earlier import may have added.

import { WXR } from "../test/import-fixtures";
import { PLACED_JPEG } from "../test/photo-fixtures";
import { expect, rowAction, test, toast, visitorGets, visitorSees } from "./site";

test("older pictures are checked from the library, and the file as uploaded stays downloadable", async ({ site, admin, page }) => {
  await admin.upload("harbour.jpg", Buffer.from(PLACED_JPEG));
  await page.goto(`${site.origin}/ctrl/media`);
  await expect(page.getByRole("button", { name: /harbour/ }).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Older pictures" })).toHaveCount(0);

  site.sql("UPDATE media SET checked = 0, width = height + 7");
  await page.reload();
  const box = page.getByRole("region", { name: "Older pictures" });
  await expect(box).toContainText("1 older picture to check");
  await box.getByRole("button", { name: "Check pictures" }).click();
  await expect(box).toContainText("1 picture checked");
  await expect(box).toContainText("right shape");
  await box.getByRole("button", { name: "Done" }).click();
  await expect(box).toHaveCount(0);

  await page.getByRole("button", { name: /harbour/ }).first().click();
  const original = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download original" }).click();
  expect((await original).suggestedFilename()).toContain("harbour");
});

test("a menu link to an entry in the trash is named when it goes, and repaired where it stands", async ({ site, admin, page }) => {
  await admin.write({ type: "page", title: "About" });
  await admin.write({ type: "page", title: "Contact us" });
  await admin.send("PUT", "/menus/header", { items: [{ label: "About", url: "/about" }, { label: "Elsewhere", url: "https://example.com/" }] });
  await visitorSees(site.origin, "/", "/about");
  await page.goto(`${site.origin}/ctrl/pages`);
  await rowAction(page, "About", "Move to trash");
  await toast(page, "The header menu still links to it.");

  await page.goto(`${site.origin}/ctrl/appearance/menus`);
  await expect(page.locator(".ap-menu-problem")).toHaveCount(1);
  await page.getByRole("button", { name: /^Choose another page/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Link to").selectOption({ label: "Contact us (/contact-us)" });
  await dialog.getByRole("button", { name: "Change link" }).click();
  await expect(page.locator(".ap-menu-problem")).toHaveCount(0);
  await page.getByRole("button", { name: "Save changes" }).click();
  await visitorSees(site.origin, "/", "/contact-us");
  await visitorSees(site.origin, "/", "https://example.com/");
});

test("Make live says what becomes a draft and which settings go back", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  await visitorGets(site.origin, "/bread", 200);
  const { versions } = await admin.send<{ versions: { generation: number }[] }>("GET", "/site-versions");
  const kept = `v${versions[0]!.generation}`;
  await admin.write({ type: "post", title: "Later words" });
  await admin.settings("general", { title: "Paper Boats" });
  await visitorSees(site.origin, "/later-words", "Paper Boats");
  await page.goto(`${site.origin}/ctrl/settings/versions`);
  await page.getByRole("button", { name: `Make live: ${kept}` }).click();
  const dialog = page.getByRole("dialog");
  const listUnder = (heading: string) => dialog.getByRole("heading", { name: heading }).locator("xpath=following-sibling::ul[1]");
  await expect(listUnder("Becomes a draft")).toHaveText("“Later words”");
  await expect(listUnder("Settings that go back")).toHaveText("Site title: “Paper Boats” becomes “My site”.");
  await expect(listUnder("What stays")).toContainText("the redirects you added");
  await dialog.getByRole("button", { name: `Make ${kept} live` }).click();
  await toast(page, new RegExp(`${kept} is (live|going live)`));
  await visitorGets(site.origin, "/later-words", 404);
  await visitorSees(site.origin, "/bread", "My site");
});

test("an import asks about an older draft with the same title, and leaves out what the owner says", async ({ site, admin, page }) => {
  const upload = async () => {
    await page.goto(`${site.origin}/ctrl/tools/import/wordpress`);
    await page.locator("input[type=file]").setInputFiles({ name: "old-site.xml", mimeType: "text/xml", buffer: Buffer.from(WXR) });
    await page.getByRole("button", { name: "Continue" }).click();
  };
  const finish = async () => {
    await page.getByRole("button", { name: "Start import" }).click();
    await expect(page.getByRole("link", { name: "View posts" })).toBeVisible({ timeout: 30_000 });
  };
  const drafts = async () => (await admin.send<{ entries: { title: string }[] }>("GET", "/entries?type=post&status=draft")).entries.filter(({ title }) => title === "A draft").length;
  await upload();
  await expect(page.getByRole("heading", { name: "May already be here" })).toHaveCount(0);
  await finish();
  expect(await drafts()).toBe(1);

  // As an import made before items kept their identity; the published page is gone, so the file still holds something new.
  site.sql("UPDATE import_items SET source_ref = NULL; UPDATE entries SET deleted_at = '2026-12-01T00:00:00.000Z' WHERE title = 'About'");
  await upload();
  const choice = page.getByLabel("What to do with A draft");
  await expect(choice).toHaveValue("import");
  await expect(page.locator(".imp-matches")).toContainText("On your site: A draft, a draft from an import on");
  await choice.selectOption({ label: "Leave it out" });
  await finish();
  await expect(page.getByText("1 left out")).toBeVisible();
  expect(await drafts()).toBe(1);
});
