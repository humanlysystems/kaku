// Appearance › Style as an owner uses it (docs/design/appearance-style): colours, a palette from Coolors,
// fonts, copying from another theme, and what a signed-out visitor then gets.

import type { Browser, Page } from "playwright/test";
import { expect, type Site, test, toast, visitorSees } from "./site";
import type { Admin } from "./site";

const COOLORS_LINK = "https://coolors.co/606c38-283618-fefae0-dda15e-bc6c25";
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

const text = (words: string, marks?: object[]) => ({ type: "text", text: words, ...(marks ? { marks } : {}) });
const paragraph = (...content: object[]) => ({ type: "paragraph", content });
const POST = { type: "doc", content: [paragraph(text("The first hour is "), text("a quiet one", [{ type: "link", attrs: { href: "https://example.com" } }]), text(".")), { type: "blockquote", content: [paragraph(text("A morning is a room."))] }] };

/** A post with a link and a quote, and the Style tab open with that post in its preview. */
async function openStyle(page: Page, site: Site, admin: Admin): Promise<void> {
  await admin.write({ type: "post", title: "Slow mornings", body_json: JSON.stringify(POST) });
  await visitorSees(site.origin, "/slow-mornings", "a quiet one");
  await page.goto(`${site.origin}/ctrl/appearance/style`);
  // On a phone the preview is behind a button, so the frame is there without being seen.
  await expect(preview(page).locator(".prose a").first()).toBeAttached();
}
const preview = (page: Page) => page.frameLocator(".st-site");
const colourIn = (at: Page | ReturnType<typeof preview>, selector: string, property = "color") => at.locator(selector).first().evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
const swatch = (page: Page, id: string) => page.locator(`.st-grid [data-swatch="${id}"]`);
const setHex = (page: Page, hex: string) => page.getByLabel("Hex colour").fill(hex);
async function save(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Save changes" }).first().click();
  await expect(page.locator(".page-actions .st-state")).toHaveText(/Live/, { timeout: 15_000 });
}
async function visitor(browser: Browser, address: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(address);
  return { page, close: () => context.close() };
}

test("one swatch recolours all that follows it, and links can leave it and come back", async ({ site, admin, page, browser }) => {
  await openStyle(page, site, admin);
  await page.getByRole("radio", { name: "Light", exact: true }).check({ force: true });
  await swatch(page, "accent").click();
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  for (const hex of ["#5B21B6", "#6D28D9"]) await setHex(page, hex);
  await expect.poll(() => colourIn(preview(page), ".prose a")).toBe(rgb("#6D28D9"));
  await expect.poll(() => colourIn(preview(page), ".prose blockquote", "border-left-color")).toBe(rgb("#6D28D9"));
  expect(requests, "a colour is tried without asking the server").toEqual([]);

  await page.getByRole("button", { name: "Links", exact: true }).click();
  await page.locator('[data-part="links"]').click();
  await page.getByRole("radio", { name: "Its own colour" }).check({ force: true });
  await page.locator(".st-controls").getByLabel("Hex colour").fill("#0F766E");
  await page.locator(".st-grid").getByLabel("Hex colour").fill("#B45309");
  await expect.poll(() => colourIn(preview(page), ".prose a")).toBe(rgb("#0F766E"));
  await expect.poll(() => colourIn(preview(page), ".prose blockquote", "border-left-color")).toBe(rgb("#B45309"));
  await page.getByRole("radio", { name: "From the palette" }).check({ force: true });
  await expect.poll(() => colourIn(preview(page), ".prose a")).toBe(rgb("#B45309"));
  await save(page);

  const seen = await visitor(browser, `${site.origin}/slow-mornings`);
  expect(await colourIn(seen.page, ".prose a")).toBe(rgb("#B45309"));
  await page.reload();
  await swatch(page, "accent").click();
  await setHex(page, "#7C2D12");
  await expect.poll(() => colourIn(preview(page), ".prose a")).toBe(rgb("#7C2D12"));
  expect(await colourIn(seen.page, ".prose a"), "nothing is public before Save changes").toBe(rgb("#B45309"));
  await seen.close();
});

test("a Coolors palette is tried, cancelled, used, undone and published", async ({ site, admin, page, browser }) => {
  await openStyle(page, site, admin);
  await page.getByRole("radio", { name: "Light", exact: true }).check({ force: true });
  await swatch(page, "line").click();
  await setHex(page, "#C0C0C0");
  const outside: string[] = [];
  page.on("request", (request) => new URL(request.url()).origin !== site.origin && outside.push(request.url()));

  await page.getByRole("button", { name: "Import palette" }).click();
  const field = page.getByLabel("Paste a Coolors link");
  await field.fill("https://coolors.co.example.com/606c38-283618");
  await expect(page.getByText("Only links to coolors.co work here.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Use palette" })).toBeDisabled();
  await field.fill(COOLORS_LINK);
  await expect(page.locator(".st-strip .st-code")).toHaveText(["#606C38", "#283618", "#FEFAE0", "#DDA15E", "#BC6C25"]);
  await expect.poll(() => colourIn(preview(page), "body", "background-color")).toBe(rgb("#FEFAE0"));
  await page.locator(".st-import").getByText("Before", { exact: true }).click();
  await expect.poll(() => colourIn(preview(page), "body", "background-color")).toBe(rgb("#FFFFFF"));
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(swatch(page, "line")).toContainText("#C0C0C0");
  await expect(swatch(page, "page")).toContainText("#FFFFFF");

  await page.getByRole("button", { name: "Import palette" }).click();
  await field.fill(COOLORS_LINK);
  await page.getByRole("button", { name: "Use palette" }).click();
  await expect(swatch(page, "page")).toContainText("#FEFAE0");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(swatch(page, "page")).toContainText("#FFFFFF");
  await expect(swatch(page, "line")).toContainText("#C0C0C0");
  await page.getByRole("button", { name: "Redo" }).click();
  await save(page);
  expect(outside).toEqual([]);

  const seen = await visitor(browser, `${site.origin}/slow-mornings`);
  expect(await colourIn(seen.page, "body", "background-color")).toBe(rgb("#FEFAE0"));
  expect(await colourIn(seen.page, ".entry-title")).toBe(rgb("#283618"));
  await seen.close();
});

test("a Coolors link that is cleared or goes wrong takes its colours back", async ({ site, admin, page, browser }) => {
  await openStyle(page, site, admin);
  await page.getByRole("radio", { name: "Light", exact: true }).check({ force: true });
  // Saved first, so that anything Save changes still offers after Cancel comes from the import.
  await save(page);
  await expect(page.getByRole("button", { name: "Save changes" }).first()).toBeDisabled();
  await page.getByRole("button", { name: "Import palette" }).click();
  const field = page.getByLabel("Paste a Coolors link");
  const use = page.getByRole("button", { name: "Use palette" });
  const colours = page.locator(".st-strip .st-code");
  const isOnThePage = (hex: string) => expect.poll(() => colourIn(preview(page), "body", "background-color")).toBe(rgb(hex));
  for (const [link, note] of [["", "The colours are read from the link itself."], ["https://coolors.co/missing", "This Coolors link has no colours in it."]] as const) {
    await field.fill(COOLORS_LINK);
    await expect(colours).toHaveCount(5);
    await isOnThePage("#FEFAE0");
    await field.fill(link);
    await expect(page.getByText(note)).toBeVisible();
    await expect(colours).toHaveCount(0);
    await expect(use).toBeDisabled();
    await isOnThePage("#FFFFFF");
  }
  await field.press("Enter");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(swatch(page, "page")).toContainText("#FFFFFF");
  await expect(page.getByRole("button", { name: "Save changes" }).first()).toBeDisabled();

  await page.getByRole("button", { name: "Import palette" }).click();
  await field.fill("https://coolors.co/missing");
  await field.fill(COOLORS_LINK);
  await expect(colours).toHaveCount(5);
  await use.press("Enter");
  await expect(swatch(page, "page")).toContainText("#FEFAE0");
  await save(page);
  const seen = await visitor(browser, `${site.origin}/slow-mornings`);
  expect(await colourIn(seen.page, "body", "background-color")).toBe(rgb("#FEFAE0"));
  await seen.close();
});

test("a title gets a font of another theme, found by clicking the page", async ({ site, admin, page, browser }) => {
  await openStyle(page, site, admin);
  await page.getByRole("button", { name: "Click to edit" }).click();
  const title = await preview(page).locator(".entry-title").boundingBox();
  await page.mouse.click(title!.x + 20, title!.y + title!.height / 2);
  await expect(page.getByRole("button", { name: /^Post and page titles/ })).toHaveAttribute("aria-expanded", "true");
  await page.locator(".st-controls").getByRole("button", { name: /^Font: / }).click();
  await page.getByLabel("Search fonts").fill("playfair");
  await page.getByRole("button", { name: /^Playfair Display/ }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("Size", { exact: true }).fill("50");
  await page.getByLabel("Size", { exact: true }).press("Enter");
  await save(page);
  const seen = await visitor(browser, `${site.origin}/slow-mornings`);
  expect(await colourIn(seen.page, ".entry-title", "font-size")).toBe("50px");
  await seen.page.evaluate(() => document.fonts.ready);
  expect(await seen.page.evaluate(() => [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replaceAll('"', "")))).toContain("Playfair Display");
  await seen.close();
});

test("styles are copied from another theme, which stays as it is", async ({ site, admin, page }) => {
  await openStyle(page, site, admin);
  await page.getByRole("button", { name: "Copy styles from…" }).click();
  await page.getByLabel("Theme", { exact: true }).selectOption({ label: "Night" });
  await expect(page.getByText("Light colours: Night is dark only, so Minimal keeps its light palette")).toBeVisible();
  await page.getByRole("checkbox", { name: /^Typography/ }).check({ force: true });
  await page.getByRole("button", { name: "Copy styles", exact: true }).click();
  await toast(page, "Styles copied from Night. Save changes to put them on your site.");
  await expect(page.getByRole("button", { name: /^Headings: Playfair Display/ })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByRole("button", { name: /^Headings: Charter/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save changes" }).first()).toBeDisabled();
});

test("on a phone the page and the controls take turns, and Save stays in reach", async ({ site, admin, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStyle(page, site, admin);
  await swatch(page, "accent").click();
  await setHex(page, "#0F766E");
  const bar = page.locator(".st-phone-bar");
  await bar.getByRole("button", { name: "Preview" }).click();
  await expect.poll(() => colourIn(preview(page), ".prose a")).toBe(rgb("#0F766E"));
  await expect(swatch(page, "accent")).toBeHidden();
  await bar.getByRole("button", { name: "Back to controls" }).click();
  await expect(page.getByLabel("Hex colour")).toHaveValue("#0F766E");
  await bar.getByRole("button", { name: "Save changes" }).click();
  await toast(page, "Appearance saved.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("the light and the dark palette are changed apart, and each visitor gets the one for their setting", async ({ site, admin, page, browser }) => {
  await openStyle(page, site, admin);
  await page.getByRole("radio", { name: "Automatic", exact: true }).check({ force: true });
  await page.getByRole("button", { name: "Import palette" }).click();
  await page.getByLabel("Paste a Coolors link").fill(COOLORS_LINK);
  await page.getByRole("button", { name: "Use palette" }).click();
  await toast(page, "To try it on the dark ones");
  // The other mode starts with the same link, as a try that Cancel takes back.
  await page.getByRole("radio", { name: "Dark colours" }).check({ force: true });
  await expect(swatch(page, "page")).toContainText("#121214");
  await page.getByRole("button", { name: "Import palette" }).click();
  await expect(page.getByLabel("Paste a Coolors link")).toHaveValue(COOLORS_LINK);
  await expect(page.locator(".st-strip .st-code")).toHaveCount(5);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(swatch(page, "page")).toContainText("#121214");
  await swatch(page, "page").click();
  await setHex(page, "#0B2027");
  await save(page);

  for (const [colorScheme, ground] of [["light", "#FEFAE0"], ["dark", "#0B2027"]] as const) {
    const context = await browser.newContext({ colorScheme });
    const seen = await context.newPage();
    await seen.goto(`${site.origin}/slow-mornings`);
    expect(await colourIn(seen, "body", "background-color"), colorScheme).toBe(rgb(ground));
    await context.close();
  }
});

test("links lose their underline until they are pointed at, and get an outline of their own for the keyboard", async ({ site, admin, page, browser }) => {
  await openStyle(page, site, admin);
  await page.getByRole("button", { name: "Links", exact: true }).click();
  await page.locator('[data-part="links"]').click();
  await page.getByLabel("Underline").selectOption({ label: "When pointed at" });
  await page.locator('[data-part="focus"]').click();
  await page.getByRole("radio", { name: "Its own colour" }).check({ force: true });
  await page.locator(".st-controls").getByLabel("Hex colour").fill("#1D4ED8");
  await save(page);

  const seen = await visitor(browser, `${site.origin}/slow-mornings`);
  const link = seen.page.locator(".prose a").first();
  expect(await colourIn(seen.page, ".prose a", "text-decoration-line")).toBe("none");
  await link.hover();
  await expect.poll(() => colourIn(seen.page, ".prose a", "text-decoration-line")).toBe("underline");
  await link.evaluate((element) => (element as HTMLElement).focus({ focusVisible: true } as FocusOptions));
  await expect.poll(() => colourIn(seen.page, ".prose a", "outline-color")).toBe(rgb("#1D4ED8"));
  await seen.close();
});

test("a colour that is hard to read is named and measured, and one press mends it", async ({ site, admin, page }) => {
  await openStyle(page, site, admin);
  await swatch(page, "accent").click();
  await setHex(page, "#FFD9C2");
  const warning = page.locator(".st-warn").filter({ hasText: "Links" }).first();
  await expect(warning).toContainText(/hard to read\. 1\.\d to 1 on page background, and small text needs 4\.5/);
  // The colour chosen stays until the owner takes the shade offered.
  await expect(swatch(page, "accent")).toContainText("#FFD9C2");
  await warning.getByRole("button", { name: "Use this shade" }).click();
  await expect(page.locator(".st-warn")).toHaveCount(0);
  await expect(swatch(page, "accent")).not.toContainText("#FFD9C2");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(swatch(page, "accent")).toContainText("#FFD9C2");
  await expect(warning).toBeVisible();
});

test("a save that fails keeps the changes, and a newer change from another tab is not overwritten", async ({ site, admin, page, context }) => {
  await openStyle(page, site, admin);
  const other = await context.newPage();
  await other.goto(`${site.origin}/ctrl/appearance/style`);
  const state = (tab: Page) => tab.locator(".page-actions .st-state");
  await swatch(page, "accent").click();
  await setHex(page, "#5B21B6");
  await page.route("**/ctrl/api/appearance", (route) => (route.request().method() === "PUT" ? route.abort() : route.continue()));
  await page.getByRole("button", { name: "Save changes" }).first().click();
  await expect(state(page)).toHaveText("Not saved");
  await expect(swatch(page, "accent")).toContainText("#5B21B6");
  await page.unroute("**/ctrl/api/appearance");
  await save(page);

  await swatch(other, "accent").click();
  await setHex(other, "#0F766E");
  await other.getByRole("button", { name: "Save changes" }).first().click();
  await expect(other.locator(".toast").filter({ hasText: /changed|reload/i }).last()).toBeVisible();
  await expect(state(other)).toHaveText("Not saved");
  const { settings } = await admin.send<{ settings: { appearance: { styles: { light: { palette: Record<string, string> } } } } }>("GET", "/settings");
  expect(settings.appearance.styles.light.palette.accent).toBe("#5B21B6");
});

test("an update that gave up says so after a reload, and Retry finishes it", async ({ site, admin, page }) => {
  await openStyle(page, site, admin);
  const state = page.locator(".page-actions .st-state");
  await expect(state).toHaveText("Live");
  // What a build that failed five times leaves behind: a change that is stored, and a job for it that gave up.
  site.sql(
    "INSERT INTO site_ops (idempotency_key, kind, payload_json, created_at) SELECT 'gave-up', kind, payload_json, created_at FROM site_ops ORDER BY seq DESC LIMIT 1; " +
      "INSERT INTO publish_jobs (id, op_seq, idempotency_key, kind, status, attempts, created_at, updated_at) SELECT 'gave-up', seq, 'gave-up', 'rebuild', 'failed', 5, created_at, created_at FROM site_ops WHERE idempotency_key = 'gave-up'",
  );
  await page.reload();
  await expect(state).toContainText("Update failed.");
  await expect.poll(() => colourIn(page, ".page-actions .st-state [type=button]", "cursor")).toBe("pointer");
  await state.getByRole("button", { name: "Retry" }).click();
  await expect(state).toHaveText("Live", { timeout: 20_000 });
});

test("maintenance is explained on the screen, and the changes made before it are kept", async ({ site, admin, page }) => {
  await openStyle(page, site, admin);
  await swatch(page, "accent").click();
  await setHex(page, "#5B21B6");
  await admin.send("PUT", "/maintenance", { on: true });
  await page.getByRole("button", { name: "Save changes" }).first().click();
  await expect(page.getByText("The site is being restored from a backup")).toBeVisible();
  await expect(page.locator(".page-actions .st-state")).toHaveText("Not saved");
  await expect(swatch(page, "accent")).toContainText("#5B21B6");
  await admin.send("PUT", "/maintenance", { on: false });
  await save(page);
  const context = await page.context().browser()!.newContext();
  const seen = await context.newPage();
  await seen.goto(`${site.origin}/slow-mornings`);
  expect(await colourIn(seen, ".prose a")).toBe(rgb("#5B21B6"));
  await context.close();
});
