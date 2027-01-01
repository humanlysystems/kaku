import { expect, rowAction, test, toast, visitorDoesNotSee, visitorGets, visitorSees } from "./site";

test("a new site: accept the invite, write and publish the first post", async ({ site, page, browserName }) => {
  test.skip(browserName === "webkit", "WebKit does not send the Secure session cookie to http://localhost.");
  await page.goto(`${site.origin}/ctrl/invite#${site.invites.owner}`);
  await page.getByLabel("Your name").fill("Sam Lee");
  await page.getByRole("button", { name: "Accept and continue" }).click();
  await page.waitForURL(/\/ctrl\/(?!invite)/);
  await page.goto(`${site.origin}/ctrl/posts/new`);
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("My first post");
  await page.getByRole("textbox", { name: "Post text" }).click();
  await page.keyboard.type("Hello from a new site.");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByRole("button", { name: "Publish now", exact: true }).click();
  await toast(page, "Published");
  await visitorSees(site.origin, "/my-first-post", "Hello from a new site.");
  await visitorSees(site.origin, "/", "My first post");
});

test("a draft saves itself and is there after a reload", async ({ site, admin, page }) => {
  await page.goto(`${admin.origin}/ctrl/posts/new`);
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Slow mornings");
  await page.getByRole("textbox", { name: "Post text" }).click();
  await page.keyboard.type("The kettle first.");
  await expect(page.getByRole("status").filter({ hasText: /^Saved/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("Slow mornings");
  await expect(page.getByRole("textbox", { name: "Post text" })).toHaveText("The kettle first.");
  await visitorGets(site.origin, "/slow-mornings", 404);
});

test("opening New and leaving again leaves no empty draft", async ({ admin, page }) => {
  await page.goto(`${admin.origin}/ctrl/posts/new`);
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toBeVisible();
  await page.goto(`${admin.origin}/ctrl/posts`);
  await expect(page.getByRole("link", { name: "All 0" })).toBeVisible();
});

test("edits to a published post stay private until they are published", async ({ site, admin, page }) => {
  const id = await admin.write({ type: "post", title: "Bread", text: "Flour and water." });
  await visitorSees(site.origin, "/bread", "Flour and water.");
  await page.goto(`${site.origin}/ctrl/posts/${id}`);
  await page.getByRole("textbox", { name: "Post text" }).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" And salt.");
  await expect(page.getByRole("status").filter({ hasText: /^Saved/ })).toBeVisible();
  await visitorDoesNotSee(site.origin, "/bread", "And salt.");
  await page.getByRole("button", { name: "Review changes" }).click();
  await page.getByRole("button", { name: "Update live post" }).click();
  await visitorSees(site.origin, "/bread", "And salt.");
});

test("a late time zone cannot move Update live post away from the pointer", async ({ site, admin, page }) => {
  const id = await admin.write({ type: "post", title: "Date check", text: "Original words" });
  await page.goto(`${site.origin}/ctrl/posts/${id}`);
  const open = page.getByRole("button", { name: "Review changes" });
  await expect(open).toBeVisible();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/ctrl/api/me", async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await open.click();
    const publish = page.locator(".ed-pub-main");
    await publish.scrollIntoViewIfNeeded();
    const before = await publish.boundingBox();
    expect(before).not.toBeNull();
    release();
    await expect(page.getByRole("group", { name: "Published date" })).toBeVisible();
    const after = await publish.boundingBox();
    expect(after).not.toBeNull();
    expect(Math.abs(after!.y - before!.y)).toBeLessThan(before!.height / 2);
  } finally {
    release();
  }
});

test("a post can be scheduled, moved to another time and taken off the schedule", async ({ site, admin, page }) => {
  const id = await admin.write({ type: "post", title: "Later on", publish: false });
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  await page.goto(`${site.origin}/ctrl/posts/${id}`);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByText("Set a date", { exact: true }).click();
  await page.locator("input[type=date]").fill(inDays(3));
  await page.locator("input[type=time]").fill("09:30");
  await page.locator(".ed-pub-main").click();
  const stored = async () => (await admin.send<{ entries: { status: string; scheduled_for?: string; scheduledFor?: string }[] }>("GET", "/entries?type=post")).entries[0]!;
  await expect.poll(async () => (await stored()).status).toBe("scheduled");
  await visitorGets(site.origin, "/later-on", 404);
  const first = JSON.stringify(await stored());

  await page.goto(`${site.origin}/ctrl/posts/${id}?open=schedule`);
  await page.getByRole("button", { name: "Change time" }).click();
  await page.locator("input[type=date]").fill(inDays(5));
  await page.locator("input[type=date]").press("Tab");
  await page.locator(".ed-sched-card, .ed-pub-body, body").last().getByRole("button", { name: "Schedule", exact: true }).click();
  await expect.poll(async () => JSON.stringify(await stored())).not.toBe(first);
  expect((await stored()).status).toBe("scheduled");

  await page.goto(`${site.origin}/ctrl/posts/${id}?open=schedule`);
  await page.getByRole("button", { name: "Cancel schedule" }).click();
  await expect.poll(async () => (await stored()).status).toBe("draft");
});

test("a page is published and put in the header menu", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  await page.goto(`${site.origin}/ctrl/pages/new`);
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("About me");
  await page.getByRole("textbox", { name: "Page text" }).click();
  await page.keyboard.type("I bake.");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByRole("button", { name: "Publish page", exact: true }).click();
  await visitorSees(site.origin, "/about-me", "I bake.");

  await page.goto(`${site.origin}/ctrl/appearance/menus`);
  await page.getByRole("region", { name: "Header menu" }).getByRole("button", { name: "+ Add menu item" }).click();
  await page.getByRole("dialog").getByRole("combobox").selectOption({ label: await page.getByRole("dialog").locator("option", { hasText: "About me" }).innerText() });
  await page.getByRole("button", { name: "Add item" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await visitorSees(site.origin, "/bread", /<nav[\s\S]*href="\/about-me"/);
});

test("a note is written in the box and published", async ({ site, admin, page }) => {
  await page.goto(`${admin.origin}/ctrl/notes`);
  await page.getByRole("textbox", { name: "New note" }).click();
  await page.keyboard.type("Tea before anything else.");
  await page.getByRole("button", { name: "Publish now" }).click();
  await visitorSees(site.origin, "/notes", "Tea before anything else.");
});

test("a post goes to the trash, comes back with Undo, and is restored as a draft", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  await page.goto(`${site.origin}/ctrl/posts`);
  await rowAction(page, "Bread", "Move to trash");
  await toast(page, "Moved to trash. It is off your site.");
  await visitorGets(site.origin, "/bread", 404);
  await page.getByRole("button", { name: "Undo" }).click();
  await toast(page, "Back in Posts, and on your site again.");
  await visitorGets(site.origin, "/bread", 200);

  await rowAction(page, "Bread", "Move to trash");
  await visitorGets(site.origin, "/bread", 404);
  await page.getByRole("link", { name: /^Trash/ }).click();
  await page.getByRole("button", { name: /^Restore/ }).click();
  await toast(page, "is back in Posts as a draft.");
  await visitorGets(site.origin, "/bread", 404);
});

test("an earlier revision comes back into the editor", async ({ site, admin, page }) => {
  const id = await admin.write({ type: "post", title: "Bread", text: "The first words.", publish: false });
  await page.goto(`${site.origin}/ctrl/posts/${id}`);
  await page.getByRole("textbox", { name: "Post text" }).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Something else.");
  await expect(page.getByRole("status").filter({ hasText: /^Saved/ })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: /Revisions/ }).click();
  await page.getByRole("button", { name: /^Today, .* Owner$/ }).last().click();
  await page.getByRole("button", { name: "Restore this revision" }).click();
  await expect(page.getByRole("textbox", { name: "Post text" })).toHaveText("The first words.");
});

test("writing is kept when saves fail, and saved when they work again", async ({ site, admin, page }) => {
  const id = await admin.write({ type: "post", title: "Bread", publish: false });
  await page.goto(`${site.origin}/ctrl/posts/${id}`);
  await page.route(`**/ctrl/api/entries/${id}`, (route) => (route.request().method() === "PUT" ? route.abort() : route.continue()));
  await page.getByRole("textbox", { name: "Post text" }).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Written offline.");
  await expect(page.getByRole("status").filter({ hasText: /not saved|couldn’t save|could not|retry|offline/i }).first()).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Post text" })).toContainText("Written offline.");
  await page.unroute(`**/ctrl/api/entries/${id}`);
  await page.keyboard.type(" Done.");
  await expect.poll(async () => JSON.stringify(await admin.send("GET", `/entries/${id}`)), { timeout: 20_000 }).toContain("Written offline. Done.");
});

test("a publish that fails says so and leaves the post a draft", async ({ site, admin, page }) => {
  const id = await admin.write({ type: "post", title: "Bread", publish: false });
  await page.route(`**/ctrl/api/entries/${id}/publish`, (route) => route.abort());
  await page.goto(`${site.origin}/ctrl/posts/${id}`);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByRole("button", { name: "Publish now", exact: true }).click();
  await expect(page.locator(".toast, .notice").filter({ hasText: /./ }).last()).toBeVisible();
  await visitorGets(site.origin, "/bread", 404);
  await page.unroute(`**/ctrl/api/entries/${id}/publish`);
  await page.getByRole("button", { name: "Publish now", exact: true }).click();
  await visitorGets(site.origin, "/bread", 200);
});
