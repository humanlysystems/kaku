// Every control in Settings that visitors can notice: changed on its screen, saved, looked for on the site and on
// the screen after a reload, then put back and looked for again. A control that saves and changes nothing fails here.
import { expect, type Page } from "playwright/test";
import { test, toast, visit, visitorSees } from "./site";

interface Setting {
  label: string;
  /** What is typed, picked, or true/false for a switch. */
  value: string | boolean;
  /** What it is put back to: how a new site has it. */
  back: string | boolean;
  path: string;
  /** What the public file or page holds while the setting has `value`, and not once it is back. */
  shows: RegExp;
  /** For a switch that takes something away: the page holds `shows` when the setting is back, and not before. */
  hides?: boolean;
}

const row = (page: Page, label: string) => page.locator(".set-row").filter({ has: page.getByText(label, { exact: true }) }).first();

async function put(page: Page, { label }: Setting, value: string | boolean): Promise<void> {
  const field = row(page, label).locator("input, select, textarea").first();
  if (typeof value === "boolean") return field.setChecked(value, { force: true });
  if ((await field.evaluate((element) => element.tagName)) === "SELECT") await field.selectOption(value);
  else await field.fill(value);
}

async function has(page: Page, { label }: Setting, value: string | boolean): Promise<void> {
  const field = row(page, label).locator("input, select, textarea").first();
  if (typeof value === "boolean") await expect(field, label).toBeChecked({ checked: value });
  else await expect(field, label).toHaveValue(value);
}

async function onTheSite(origin: string, settings: Setting[], changed: boolean): Promise<void> {
  for (const { label, path, shows, hides = false } of settings) {
    await expect(async () => {
      const page = await visit(origin, path);
      expect(shows.test(page), `${label} on ${path}`).toBe(changed !== hides);
    }).toPass({ timeout: 10_000 });
  }
}

const POST = "/slow-bread";
const TABS: Record<string, Setting[]> = {
  "": [
    { label: "Site title", value: "Paper Boats", back: "Old name", path: "/", shows: /Paper Boats/ },
    { label: "Tagline", value: "Folded by hand", back: "", path: "/", shows: /Folded by hand/ },
    { label: "Site language", value: "de", back: "en", path: POST, shows: /<html[^>]* lang="de"/ },
    { label: "Date format", value: "yyyy-MM-dd", back: "d MMMM yyyy", path: POST, shows: />\s*\d{4}-\d\d-\d\d\s*</ },
    { label: "Owner name", value: "Ada Quill Studio", back: "", path: "/", shows: /Ada Quill Studio/ },
    { label: "Public contact email", value: "hello@site.example", back: "", path: "/contact", shows: /mailto:hello@site\.example/ },
  ],
  "/reading": [
    { label: "Show reading time", value: false, back: true, path: POST, shows: /min read/, hides: true },
    { label: "Allow comments on posts", value: false, back: true, path: POST, shows: /comment/i, hides: true },
    { label: "Site search", value: false, back: true, path: "/", shows: /href="\/search"|action="\/search"|search-toggle/, hides: true },
    { label: "Share buttons on posts", value: true, back: false, path: POST, shows: /class="[^"]*share/ },
  ],
  "/seo": [
    { label: "Search title", value: "Boats, folded", back: "", path: "/", shows: /<title>Boats, folded/ },
    { label: "Default description", value: "A site about paper boats.", back: "", path: "/", shows: /name="description" content="A site about paper boats\."/ },
    { label: "Let AI answer engines read and cite the site", value: false, back: true, path: "/robots.txt", shows: /OAI-SearchBot\nDisallow: \/\n/ },
    { label: "Let AI companies train on the site", value: true, back: false, path: "/robots.txt", shows: /GPTBot\nDisallow: \/\n/, hides: true },
    { label: "Site summary for AI", value: "Everything about folding.", back: "", path: "/llms.txt", shows: /Everything about folding\./ },
    { label: "Google Search Console", value: "google-code-1", back: "", path: "/", shows: /google-site-verification" content="google-code-1"/ },
    { label: "Bing Webmaster Tools", value: "B1C0DE", back: "", path: "/", shows: /msvalidate\.01" content="B1C0DE"/ },
  ],
  "/email": [{ label: "Contact form on /contact", value: false, back: true, path: "/contact", shows: /id="contact-form"/, hides: true }],
  "/privacy": [
    { label: "Show a privacy policy", value: true, back: false, path: "/", shows: /href="\/privacy"/ },
    { label: "Your own text", value: "We keep nothing else.", back: "", path: "/privacy", shows: /We keep nothing else\./ },
    { label: "Show a cookie notice", value: true, back: false, path: "/", shows: /cookie/i },
  ],
};

test("a site hidden from search says so on its pages, and lets search engines read that", async ({ site, admin }) => {
  await admin.write({ type: "post", title: "Slow bread" });
  await admin.settings("seo", { noindex: true });
  await visitorSees(site.origin, POST, 'name="robots" content="noindex"');
  const robots = await visit(site.origin, "/robots.txt");
  expect(robots).toContain("User-agent: *\nAllow: /\n");
  expect(robots).toContain("User-agent: OAI-SearchBot\nDisallow: /\n");
  expect(robots).not.toContain("Sitemap:");
});

for (const [tab, settings] of Object.entries(TABS)) {
  test(`every control in Settings › ${tab.slice(1) || "general"} changes the site, stays after a reload and goes back`, async ({ site, admin, page }) => {
    await admin.write({ type: "post", title: "Slow bread" });
    // The contact form and address show on the owner's own page at /contact.
    await admin.write({ type: "page", title: "Contact" });
    await admin.settings("general", { title: "Old name" });
    const open = async () => {
      await page.goto(`${site.origin}/ctrl/settings${tab}`);
      await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
    };
    const save = async () => {
      await page.getByRole("button", { name: "Save changes" }).click();
      await toast(page, /saved/i);
    };
    await open();
    for (const setting of settings) await has(page, setting, setting.back);
    await onTheSite(site.origin, settings, false);

    for (const setting of settings) await put(page, setting, setting.value);
    await save();
    await onTheSite(site.origin, settings, true);
    await open();
    for (const setting of settings) await has(page, setting, setting.value);

    for (const setting of settings) await put(page, setting, setting.back);
    await save();
    await onTheSite(site.origin, settings, false);
    await open();
    for (const setting of settings) await has(page, setting, setting.back);
  });
}

test("the contact form says it needs a page at /contact while the site has none", async ({ site, admin, page }) => {
  const hint = page.getByText("Your site has no published page at /contact yet");
  await page.goto(`${site.origin}/ctrl/settings/email`);
  await expect(hint).toBeVisible();
  const add = page.getByRole("link", { name: "Add the page" });
  // Inside a sentence, colour alone does not tell a link apart.
  await expect(add).toHaveCSS("text-decoration-line", "underline");
  await add.click();
  await expect(page).toHaveURL(/\/ctrl\/pages\//);
  await admin.write({ type: "page", title: "Contact" });
  const counted = page.waitForResponse((answer) => answer.url().includes("/entries?type=page&status=published"));
  await page.goto(`${site.origin}/ctrl/settings/email`);
  await counted;
  await expect(page.getByRole("switch", { name: /^Contact form on \/contact/ })).toBeVisible();
  await expect(hint).toHaveCount(0);
});
