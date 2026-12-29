import { expect, test, toast, visitorGets, visitorSees } from "./site";

const PHONE = { width: 390, height: 844 };

test("on a phone: open the menu, write a post and publish it", async ({ site, admin, page }) => {
  await page.setViewportSize(PHONE);
  await page.goto(`${admin.origin}/ctrl/`);
  await page.getByRole("button", { name: "Content" }).click();
  await page.getByRole("menuitem", { name: /^Posts/ }).or(page.getByRole("link", { name: /^Posts/ })).first().click();
  await page.waitForURL(/\/ctrl\/posts$/);
  await expect(page.getByRole("heading", { name: "Posts", level: 1 })).toBeVisible();
  await page.goto(`${site.origin}/ctrl/posts/new`);
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("From my phone");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  const publish = page.locator(".ed-pub-main");
  await expect(publish).toBeInViewport({ ratio: 1 });
  await expect.poll(() => publish.evaluate((button) => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await publish.click();
  await visitorGets(site.origin, "/from-my-phone", 200);
});

test("on a phone: the site’s own menu opens and leads to a page", async ({ site, admin, page }) => {
  await admin.write({ type: "page", title: "About me", text: "I bake." });
  await admin.send("PUT", "/menus/header", { items: [{ label: "Home", url: "/" }, { label: "About me", url: "/about-me" }] });
  await visitorSees(site.origin, "/", "About me");
  await page.setViewportSize(PHONE);
  await page.goto(site.origin);
  await page.locator("summary, button").filter({ hasText: /menu/i }).or(page.getByLabel(/menu/i).locator("visible=true")).first().click();
  await page.getByRole("link", { name: "About me" }).locator("visible=true").click();
  await expect(page.getByText("I bake.")).toBeVisible();
});

for (const width of [320, 390, 768, 1280]) {
  test(`admin screens do not scroll sideways at ${width} pixels`, async ({ site, admin, page }) => {
    await page.setViewportSize({ width, height: 800 });
    await admin.write({ type: "post", title: "A title long enough to need more than one line on a small screen, and then some more words" });
    for (const path of ["", "posts", "notes", "pages", "projects", "media", "messages", "users", "tools", "integrations", "appearance", "appearance/style", "appearance/menus", "appearance/layouts", "settings", "settings/reading", "settings/seo", "settings/email", "settings/privacy", "settings/versions", "settings/security", "account", "account/security"]) {
      await page.goto(`${site.origin}/ctrl/${path}`);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `/ctrl/${path}`).toBeLessThanOrEqual(0);
    }
  });
}

for (const width of [320, 390, 768]) {
  test(`rows keep their words and their buttons in view at ${width} pixels`, async ({ site, admin, page }) => {
    await page.setViewportSize({ width, height: 800 });
    await admin.write({ type: "note", title: "Long note", text: "Three days on foot, and one very good pie. ".repeat(6) });

    await page.goto(`${site.origin}/ctrl/notes`);
    const noteMenu = page.locator(".row-dots").first();
    await noteMenu.scrollIntoViewIfNeeded();
    const menuBox = await noteMenu.boundingBox();
    const listBox = await page.locator(".lists-table").boundingBox();
    expect(menuBox!.x + menuBox!.width, "a long note leaves room for its menu").toBeLessThanOrEqual(listBox!.x + listBox!.width);

    await page.goto(`${site.origin}/ctrl/appearance/menus`);
    const placeLabel = page.locator(".ap-row:has(> .seg) > :first-child").first();
    expect((await placeLabel.boundingBox())!.width, "the label beside the menu places").toBeGreaterThanOrEqual(150);

    await page.goto(`${site.origin}/ctrl/settings/privacy`);
    await expect(page.locator(".set-row > .switch").first()).toBeVisible();
    const switchesBelow = await page.locator(".set-row:has(> .switch)").evaluateAll((rows) => rows.filter((row) => row.querySelector(".switch")!.getBoundingClientRect().top >= row.querySelector(".set-label")!.getBoundingClientRect().bottom).length);
    expect(switchesBelow, "switches under their label").toBe(0);
  });
}

test("with the keyboard: menus and dialogs take the focus, close with Escape and give it back", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  await page.goto(`${site.origin}/ctrl/posts`);
  const dots = page.locator(".row-dots");
  await dots.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Edit" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Move to trash" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu").locator("visible=true")).toHaveCount(0);
  await expect(dots).toBeFocused();

  await page.goto(`${site.origin}/ctrl/settings/reading`);
  const edit = page.getByRole("button", { name: "Edit Intro" });
  await edit.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.closest("dialog") !== null)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(edit).toBeFocused();
});

test("a button in Settings › Reading keeps the focus when counts arrive and when its dialog closes", async ({ admin, page }) => {
  let arrive = () => {};
  const held = new Promise<void>((resolve) => (arrive = resolve));
  await page.route("**/ctrl/api/entries?*", async (route) => (await held, route.continue()));
  await page.goto(`${admin.origin}/ctrl/settings/reading`);
  for (const [name, dialog] of [["Edit Intro", "Edit Intro"], ["Edit Blog", /Blog|section/i]] as const) {
    const edit = page.getByRole("button", { name, exact: true });
    await edit.focus();
    arrive();
    await expect(page.getByText("/blog · 0 posts")).toBeVisible();
    await expect(edit).toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: dialog }).getByRole("button", { name: /Done|Save/ }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(edit).toBeFocused();
  }
});

test("the focus comes back to its button when the counts arrive while the dialog is open", async ({ admin, page }) => {
  for (const name of ["Edit Intro", "Edit Blog"]) {
    let arrive = () => {};
    const held = new Promise<void>((resolve) => (arrive = resolve));
    await page.unrouteAll();
    await page.route("**/ctrl/api/entries?*", async (route) => (await held, route.continue()));
    await page.goto(`${admin.origin}/ctrl/settings/reading`);
    const edit = page.getByRole("button", { name, exact: true });
    await edit.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    arrive();
    await expect(page.getByText("/blog · 0 posts")).toBeAttached();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(edit).toBeFocused();
  }
});

test("with the keyboard alone: write a post and publish it", async ({ site, admin, page, browserName }) => {
  // Safari’s Tab key goes to fields only; with Option it goes to buttons too.
  const next = browserName === "webkit" ? "Alt+Tab" : "Tab";
  await page.goto(`${admin.origin}/ctrl/posts/new`);
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toBeFocused();
  await page.keyboard.type("By keyboard");
  await page.getByRole("button", { name: "Publish", exact: true }).press("Enter");
  await expect(page.getByRole("button", { name: "Publish now", exact: true })).toBeVisible();
  const reached = async () => page.evaluate(() => document.activeElement?.textContent === "Publish now");
  for (let presses = 0; presses < 60 && !(await reached()); presses++) await page.keyboard.press(next);
  expect(await reached()).toBe(true);
  await page.keyboard.press("Enter");
  await toast(page, "Published");
  await visitorGets(site.origin, "/by-keyboard", 200);
});

test("the writing screen has a main landmark", async ({ admin, page }) => {
  await page.goto(`${admin.origin}/ctrl/posts/new`);
  await expect(page.getByRole("main").getByRole("textbox", { name: "Title", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("main").getByRole("button", { name: "Publish now", exact: true })).toBeVisible();
});
