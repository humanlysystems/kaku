import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { WXR } from "../test/import-fixtures";
import { acceptInvite, expect, test, toast, visit, visitorDoesNotSee, visitorGets, visitorSees } from "./site";

test("an earlier site version is made live, and settings still change after it", async ({ site, admin, page }) => {
  // A reader can see a post before its restore point is ready. Keep the two publishes in distinct versions.
  const publish = async (title: string, path: string) => {
    await admin.write({ type: "post", title });
    await visitorGets(site.origin, path, 200);
    await expect.poll(async () => {
      const { versions } = await admin.send<{ versions: { status: string; summary: string | null }[] }>("GET", "/site-versions");
      return versions.find(version => version.status === "live")?.summary;
    }).toContain(title);
  };
  await publish("Bread", "/bread");
  await publish("Later words", "/later-words");
  await page.goto(`${site.origin}/ctrl/settings/versions`);
  const bread = page.getByRole("row").filter({ hasText: "Bread" });
  const kept = await bread.getByRole("cell").first().innerText();
  await bread.getByRole("button", { name: `Make live: ${kept}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: `Make ${kept} live` }).click();
  await toast(page, new RegExp(`${kept} is (live|going live)`));
  await visitorGets(site.origin, "/later-words", 404);
  await visitorGets(site.origin, "/bread", 200);

  await page.getByRole("link", { name: "General" }).click();
  await page.getByRole("textbox", { name: /^Site title/ }).fill("The bread site");
  await page.getByRole("button", { name: "Save changes" }).click();
  await visitorSees(site.origin, "/bread", "The bread site");
  await visitorGets(site.origin, "/later-words", 404);
});

test("a comment waits, shows when approved and goes when deleted", async ({ site, admin, page }) => {
  const id = await admin.write({ type: "post", title: "Bread" });
  await visitorGets(site.origin, "/bread", 200);
  const sent = await fetch(`${site.origin}/_kaku/forms/comment`, {
    method: "POST",
    headers: { Origin: site.origin, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ entry_id: id, name: "Kim", email: "", body: "I tried this today.", "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX" }).toString(),
    redirect: "manual",
  });
  expect(sent.headers.get("location")).toContain("comment=waiting");
  expect(await visit(site.origin, "/bread")).not.toContain("I tried this today.");
  await page.goto(`${site.origin}/ctrl/messages?folder=comments`);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await visitorSees(site.origin, "/bread", "I tried this today.");
  await page.getByRole("link", { name: "1 published" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await visitorDoesNotSee(site.origin, "/bread", "I tried this today.");
});

test("a WordPress export is imported, checked first, and its posts are on the site", async ({ site, admin, page }) => {
  await page.goto(`${admin.origin}/ctrl/tools/import`);
  await page.getByRole("link", { name: "Import from WordPress" }).click();
  await page.locator("input[type=file]").setInputFiles({ name: "old-site.xml", mimeType: "text/xml", buffer: Buffer.from(WXR) });
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Start import" }).click();
  await expect(page.getByRole("link", { name: "View posts" })).toBeVisible({ timeout: 30_000 });
  const redirects = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download all as CSV" }).click();
  expect(readFileSync(await (await redirects).path(), "utf8")).toContain("slow-mornings");
  await page.getByRole("link", { name: "View posts" }).click();
  await expect(page.getByText("Notes on slow mornings").first()).toBeVisible();
  const { entries } = await admin.send<{ entries: { title: string; live_path: string | null }[] }>("GET", "/entries?type=post&status=published");
  const imported = entries.find((entry) => entry.title === "Notes on slow mornings");
  await visitorSees(site.origin, imported!.live_path!, "Notes on slow mornings");
});

test("the export holds every entry and picture", async ({ site, admin, page, context }) => {
  const drawing = await context.newPage();
  await drawing.setContent('<body style="background:teal">');
  const cover = await admin.upload("harbour.jpg", await drawing.screenshot({ type: "jpeg" }));
  await admin.write({ type: "post", title: "Bread", text: "Flour and water.", cover_media_id: cover });
  await admin.write({ type: "page", title: "About me", text: "I bake.", publish: false });
  await page.goto(`${site.origin}/ctrl/tools/export`);
  // The browser saves the file itself: nothing of the zip passes through the page.
  await page.evaluate(() => { URL.createObjectURL = () => { throw new Error("The page held the zip."); }; });
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download zip" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^kaku-export-\d{4}-\d\d-\d\d\.zip$/);
  const archive = await file.path();
  // Read with the system's own tool, which also shows that others can open the file.
  const unzip = (...options: string[]) => execFileSync("unzip", options, { encoding: "latin1", maxBuffer: 50 * 1024 * 1024 });
  const files = unzip("-Z1", archive).split("\n");
  const text = (match: RegExp) => unzip("-p", archive, files.find((name) => match.test(name)) ?? "missing");
  expect(text(/bread[^/]*\.html$/)).toContain("Flour and water.");
  expect(text(/about-me[^/]*\.html$/)).toContain("I bake.");
  expect(text(/\.jpe?g$/).length).toBeGreaterThan(1000);
});

test("search finds a post, and the generated files name it", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread for beginners" });
  await admin.write({ type: "post", title: "Hidden draft", publish: false });
  for (const path of ["/sitemap.xml", "/feed.xml", "/search-index.json", "/llms.txt"]) {
    await visitorSees(site.origin, path, "bread-for-beginners");
    expect(await visit(site.origin, path), path).not.toMatch(/hidden-draft/i);
  }
  expect(await visit(site.origin, "/robots.txt")).toContain("/sitemap.xml");
  await page.goto(`${site.origin}/search?q=beginners`);
  await expect(page.getByRole("main").getByText("Bread for beginners").first()).toBeVisible();
});

test("an author writes and publishes their own posts and nothing else", async ({ site, admin, browser }) => {
  const id = await admin.write({ type: "post", title: "The owner’s post", slug: "owners-post" });
  const context = await browser.newContext();
  try {
    const author = await acceptInvite(context, site.origin, site.invites.author, "Ari");
    const page = await context.newPage();
    await author.write({ type: "post", title: "By Ari" });
    await visitorGets(site.origin, "/by-ari", 200);
    await page.goto(`${site.origin}/ctrl/posts`);
    await expect(page.getByText("By Ari").first()).toBeVisible();
    await page.goto(`${site.origin}/ctrl/`);
    await expect(page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Settings" })).toHaveCount(0);
    for (const [method, path, body] of [["PUT", `/entries/${id}`, { version: 2, title: "Taken" }], ["GET", "/settings", undefined], ["GET", "/users", undefined], ["DELETE", `/entries/${id}`, undefined]] as const) {
      await expect(author.send(method, path, body), `${method} ${path}`).rejects.toThrow(/ 40[34]: /);
    }
  } finally {
    await context.close();
  }
});

test("an editor changes menus and others’ posts, and not the settings", async ({ site, admin, browser }) => {
  const id = await admin.write({ type: "post", title: "Bread" });
  const context = await browser.newContext();
  try {
    const editor = await acceptInvite(context, site.origin, site.invites.editor, "Eli");
    const page = await context.newPage();
    await page.goto(`${site.origin}/ctrl/posts/${id}`);
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Better bread");
    await page.getByRole("button", { name: "Review changes" }).click();
    await page.getByRole("button", { name: "Update live post" }).click();
    await visitorSees(site.origin, "/bread", "Better bread");
    await page.goto(`${site.origin}/ctrl/appearance/menus`);
    await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
    await expect(editor.send("PUT", "/settings/general", { siteTitle: "Mine" })).rejects.toThrow(/ 403: /);
    await expect(editor.send("GET", "/users")).rejects.toThrow(/ 403: /);
  } finally {
    await context.close();
  }
});

test("on a phone, Users and Site versions show every action without scrolling sideways", async ({ site, admin, page }) => {
  const PHONE_WIDTHS = [320, 390];
  const withinScreen = async (name: string | RegExp) => {
    const control = page.getByRole("button", { name }).first();
    await control.scrollIntoViewIfNeeded();
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(await page.locator(".lists-table").first().evaluate((table) => table.scrollWidth - table.clientWidth)).toBe(0);
  };
  await admin.write({ type: "post", title: "A rather long title about walking the ridge in October" });
  await visitorGets(site.origin, "/a-rather-long-title-about-walking-the-ridge-in-october", 200);
  for (const width of PHONE_WIDTHS) {
    await page.setViewportSize({ width, height: 780 });
    await page.goto(`${site.origin}/ctrl/users`);
    await expect(page.getByText("Owner · Emailed code").first()).toBeVisible();
    await withinScreen(/^Resend invite to/);
    await withinScreen(/^Cancel invite to/);
    await page.goto(`${site.origin}/ctrl/settings/versions`);
    await withinScreen(/^Make live: v/);
  }
});
