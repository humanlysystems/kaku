// A button pressed twice does its work once, for visitors and in the admin, and a photo a phone stored on
// its side gets the shape it is shown in.

import { expect, type Page } from "playwright/test";
import { type Admin, test, visit, visitorGets, visitorSees } from "./site";

/** Stands in for the bot check's own script, which tests do not load from Cloudflare. */
async function passBotCheck(page: Page, form: string): Promise<void> {
  await page.locator(form).evaluate((element) => {
    element.querySelectorAll('[name="cf-turnstile-response"]').forEach((old) => old.remove());
    element.append(Object.assign(document.createElement("input"), { type: "hidden", name: "cf-turnstile-response", value: "XXXX.DUMMY.TOKEN.XXXX" }));
  });
}

const count = async (admin: Admin, path: string, list: string): Promise<number> => (await admin.send<Record<string, unknown[]>>("GET", path))[list]!.length;

test("a visitor who presses Send again while waiting sends one message and one comment", async ({ site, admin, page, browserName }) => {
  await page.route("https://challenges.cloudflare.com/**", (route) => route.abort());
  // The site has the form at once, and its answer takes a second, as on a slow phone. WebKit does not take a
  // redirect from a test, so there the answer comes at its own speed.
  if (browserName !== "webkit") await page.route("**/_kaku/forms/*", async (route) => {
    const response = await route.fetch({ maxRedirects: 0 });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.fulfill({ response }).catch(() => undefined);
  });
  await admin.write({ type: "page", title: "Contact" });
  await admin.write({ type: "post", title: "Bread" });
  await visitorSees(site.origin, "/contact", 'id="contact-form"');
  for (const [path, form, answer] of [["/contact", "#contact-form", /message=sent/], ["/bread", "#comment-form", /comment=waiting/]] as const) {
    await page.goto(site.origin + path);
    if (path === "/bread") await page.locator("summary", { hasText: "Leave a comment" }).click();
    await page.locator(`${form} [name="name"]`).fill("Kim");
    await page.locator(`${form} [name="email"]`).fill("kim@site.example");
    await page.locator(`${form} [name="body"]`).fill("Sent once.");
    await passBotCheck(page, form);
    // Pressed from inside the page, as Playwright's own click waits for the first answer.
    await page.locator(`${form} [type="submit"]`).evaluate((button: HTMLButtonElement) => {
      button.click();
      setTimeout(() => button.click(), 400);
    });
    await expect(page).toHaveURL(answer);
  }
  expect(await count(admin, "/messages", "messages")).toBe(1);
  expect(await count(admin, "/comments", "comments")).toBe(1);
});

test("double clicks on Publish and on New make one note and one post", async ({ site, admin, page }) => {
  await page.goto(`${site.origin}/ctrl/notes`);
  await page.getByRole("textbox", { name: "New note" }).click();
  await page.keyboard.type("Tea before anything else.");
  await page.getByRole("button", { name: "Publish now" }).dblclick();
  await visitorSees(site.origin, "/notes", "Tea before anything else.");
  expect(await count(admin, "/entries?type=note", "entries")).toBe(1);

  await page.goto(`${site.origin}/ctrl/posts/new`);
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Bread");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.locator(".ed-pub-main").dblclick();
  await visitorGets(site.origin, "/bread", 200);
  expect(await count(admin, "/entries?type=post", "entries")).toBe(1);
});

/** A picture stored 1600 by 900 with a note, as phones write, to turn it a quarter to the right. */
async function sidewaysPhoto(page: Page): Promise<Buffer> {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.setContent('<body style="margin:0;background:linear-gradient(90deg,teal,tomato)">');
  const plain = await page.screenshot({ type: "jpeg" });
  const exif = Buffer.from("ffe100224578696600004d4d002a00000008000101120003000000010006000000000000", "hex");
  return Buffer.concat([plain.subarray(0, 2), exif, plain.subarray(2)]);
}

test("two photos dropped together both arrive, and an upright phone photo keeps its shape", async ({ site, admin, page, context }) => {
  const photo = await sidewaysPhoto(await context.newPage());
  await page.goto(`${site.origin}/ctrl/media`);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload" }).click();
  await (await chooser).setFiles([1, 2].map((number) => ({ name: `beach-${number}.jpg`, mimeType: "image/jpeg", buffer: photo })));
  await expect(page.locator(".media-tile[data-id]")).toHaveCount(2);
  const { media } = await admin.send<{ media: { id: string; width: number; height: number; variants: number[] }[] }>("GET", "/media");
  // The copies are never wider than the 900 pixels the photo is shown at.
  for (const item of media) expect([item.width, item.height, item.variants.every((width) => width < 900)]).toEqual([900, 1600, true]);

  await admin.write({ type: "post", title: "Beach", cover_media_id: media[0]!.id });
  await visitorSees(site.origin, "/beach", 'width="900" height="1600"');
  expect(await visit(site.origin, "/beach")).not.toContain('width="1600"');
});
