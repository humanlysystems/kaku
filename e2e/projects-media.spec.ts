import { expect, type Page } from "playwright/test";
import { rowAction, test, toast, visit, visitorGets, visitorSees } from "./site";

/** A plain picture of one colour. */
async function picture(page: Page, colour: string): Promise<Buffer> {
  await page.setContent(`<body style="margin:0;background:${colour}">`);
  return page.screenshot({ type: "jpeg", clip: { x: 0, y: 0, width: 640, height: 400 } });
}

const PROJECTS_SECTION = { path: "/projects", name: "Projects", description: "", type: "project", layout: "list-by-year", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };

test("a project is made with a page of its own, and one without", async ({ site, admin, page }) => {
  for (const [name, ownPage] of [["Harbour map", true], ["Paper boats", false]] as const) {
    await page.goto(`${admin.origin}/ctrl/projects/new`);
    await page.getByRole("textbox", { name: "Name" }).fill(name);
    await page.getByRole("textbox", { name: "One line" }).fill(`${name}, drawn by hand`);
    await page.getByRole("checkbox", { name: /Give it its own page/ }).setChecked(ownPage);
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await visitorGets(site.origin, ownPage ? "/harbour-map" : "/paper-boats", ownPage ? 200 : 404);
  }
});

test("the order of published projects changes on the site", async ({ site, admin, page }) => {
  const { settings } = await admin.send<{ settings: { reading: { sections: object[] } } }>("GET", "/settings");
  await admin.settings("reading", { sections: [...settings.reading.sections, PROJECTS_SECTION] });
  for (const title of ["First", "Second", "Third"]) await admin.write({ type: "project", title: `${title} project`, fields: { ownPage: true, status: "active", line: title } });
  const order = async () => [...(await visit(site.origin, "/projects")).matchAll(/(First|Second|Third) project/g)].map((match) => match[1]).filter((name, at, all) => all.indexOf(name) === at);
  await expect.poll(async () => (await order()).length).toBe(3);
  const [top, middle, last] = await order();
  await page.goto(`${site.origin}/ctrl/projects`);
  await page.getByRole("button", { name: `Move ${last} project up` }).click();
  await expect.poll(order).toEqual([top, last, middle]);
});

test("a picture is uploaded, and its alt text reaches the site", async ({ site, admin, page, context }) => {
  const file = await picture(await context.newPage(), "teal");
  await page.goto(`${site.origin}/ctrl/media`);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload" }).click();
  await (await chooser).setFiles({ name: "harbour.jpg", mimeType: "image/jpeg", buffer: file });
  await page.getByRole("button", { name: /harbour/ }).first().click();
  const { media } = await admin.send<{ media: { id: string }[] }>("GET", "/media");
  await admin.write({ type: "post", title: "Bread", cover_media_id: media[0]!.id });
  await page.getByLabel("Alt text").fill("A quiet harbour");
  await page.getByLabel("Alt text").press("Tab");
  await visitorSees(site.origin, "/bread", 'alt="A quiet harbour"');
  await page.reload();
  await page.getByRole("button", { name: /harbour/ }).first().click();
  await expect(page.getByLabel("Alt text"), "kept in the library").toHaveValue("A quiet harbour");
  await admin.write({ type: "post", title: "Another post" });
  await visitorSees(site.origin, "/another-post", "Another post");
  await visitorSees(site.origin, "/bread", 'alt="A quiet harbour"');
});

test("a project without a page of its own is unpublished from the list, and the other stays", async ({ site, admin, page }) => {
  const { settings } = await admin.send<{ settings: { reading: { sections: object[] } } }>("GET", "/settings");
  await admin.settings("reading", { sections: [...settings.reading.sections, PROJECTS_SECTION] });
  for (const title of ["Paper boats", "Kite"]) await admin.write({ type: "project", title, fields: { status: "active", line: `${title}, by hand` } });
  await visitorSees(site.origin, "/projects", "Paper boats, by hand");
  await visitorSees(site.origin, "/projects", "Kite, by hand");
  await page.goto(`${site.origin}/ctrl/projects`);
  await rowAction(page, "Paper boats", "Unpublish");
  await toast(page, "Unpublished.");
  await expect.poll(async () => (await visit(site.origin, "/projects")).includes("Paper boats")).toBe(false);
  expect(await visit(site.origin, "/projects")).toContain("Kite, by hand");
  await page.reload();
  await rowAction(page, "Paper boats", "Publish");
  await visitorSees(site.origin, "/projects", "Paper boats, by hand");
});

test("the cover of a published post is replaced", async ({ site, admin, page, context }) => {
  const drawing = await context.newPage();
  const [first, second] = [await admin.upload("first.jpg", await picture(drawing, "teal")), await admin.upload("second.jpg", await picture(drawing, "tomato"))];
  const id = await admin.write({ type: "post", title: "Bread", cover_media_id: first });
  const cover = async () => /<main[\s\S]*?<img[^>]+src="([^"]+)"/.exec(await visit(site.origin, "/bread"))?.[1];
  await expect.poll(cover).toBeTruthy();
  const before = await cover();
  await page.goto(`${site.origin}/ctrl/posts/${id}`);
  await page.getByRole("button", { name: "Review changes" }).click();
  await page.getByRole("button", { name: "Change cover" }).click();
  await page.getByRole("menuitem", { name: "Choose from Media" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /second/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Update live post" }).click();
  await expect.poll(cover).not.toBe(before);
  expect(second).toBeTruthy();
});

test("the … button closes the menu it opened", async ({ site, admin, page }) => {
  await admin.write({ type: "post", title: "Bread" });
  await page.goto(`${site.origin}/ctrl/posts`);
  const dots = page.locator(".row-dots");
  for (let round = 0; round < 2; round++) {
    await dots.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(dots).toHaveAttribute("aria-expanded", "true");
    await dots.click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(dots).toHaveAttribute("aria-expanded", "false");
  }
});
