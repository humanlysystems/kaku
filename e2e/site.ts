// What every browser test starts from: an empty site, its owner signed in, and short ways to prepare content through
// the admin's own API. A test does the thing it is about on the screen; only what comes before it uses these.

import { type APIRequestContext, type BrowserContext, expect, type Page, test as base } from "playwright/test";
import { startLocalSite } from "../scripts/local-site.mjs";

/** Three ports per worker leave the last site's port alone while its server closes. */
const FIRST_PORT = 8970;
const PORTS_PER_WORKER = 3;

export type EntryType = "post" | "page" | "project" | "note";

export interface Site {
  origin: string;
  /** The code in the invite link of one person per role. */
  invites: Record<"owner" | "editor" | "author", string>;
  /** Changes the database, for what only an older version of Kaku leaves in it. */
  sql: (command: string) => void;
}

export interface NewEntry {
  type: EntryType;
  title: string;
  text?: string;
  slug?: string;
  publish?: boolean;
  fields?: Record<string, unknown>;
  [column: string]: unknown;
}

/** The admin's API as the signed-in person, for preparing content and for reading what was stored. */
export class Admin {
  constructor(readonly origin: string, private readonly request: APIRequestContext, private readonly headers: Record<string, string> = {}) {}

  async send<T = Record<string, unknown>>(method: string, path: string, data?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const response = await this.request.fetch(`${this.origin}/ctrl/api${path}`, { method, headers: { Origin: this.origin, ...this.headers, ...headers }, data: data as never });
    if (!response.ok()) throw new Error(`${method} ${path} answered ${response.status()}: ${await response.text()}`);
    return (await response.json()) as T;
  }

  /** Writes an entry, and publishes it unless told not to. Returns its id. */
  async write({ type, title, text = `${title}, in a few words.`, slug = slugOf(title), publish = true, fields, ...columns }: NewEntry): Promise<string> {
    const { id } = await this.send<{ id: string }>("POST", "/entries", { type });
    const { version } = await this.send<{ version: number }>("PUT", `/entries/${id}`, { version: 1, ...(type === "note" ? {} : { title, slug }), ...(fields ? { fields } : {}), body_json: JSON.stringify(paragraph(text)), ...columns });
    if (publish) await this.send("POST", `/entries/${id}/publish`, { version });
    return id;
  }

  async upload(name: string, picture: Buffer): Promise<string> {
    const { media } = await this.send<{ media: { id: string } }>("POST", `/media?filename=${name}`, picture, { "Content-Type": "application/octet-stream" });
    return media.id;
  }

  /** Changes some of one settings group and keeps the rest. */
  async settings(group: string, change: Record<string, unknown>): Promise<void> {
    const { settings } = await this.send<{ settings: Record<string, Record<string, unknown>> }>("GET", "/settings");
    await this.send("PUT", `/settings/${group}`, { ...settings[group], ...change });
  }
}

export const slugOf = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const paragraph = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

/** Signs a browser in with an invite, without the invite page, and returns the admin's API as that person. */
export async function acceptInvite(context: BrowserContext, origin: string, token: string, name: string): Promise<Admin> {
  const answer = await context.request.post(`${origin}/ctrl/api/auth/invite`, { headers: { Origin: origin }, data: { token, name } });
  expect(answer.ok()).toBe(true);
  // The session cookie is Secure. WebKit keeps it but does not send it to http://localhost, so it is sent by hand.
  const cookies = (await context.storageState()).cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  const headers = { Cookie: cookies };
  if (context.browser()?.browserType().name() === "webkit") await context.setExtraHTTPHeaders(headers);
  return new Admin(origin, context.request, headers);
}

/** Waits until a visitor gets a page that holds, or no longer holds, some text. */
export async function visitorSees(origin: string, path: string, text: string | RegExp): Promise<void> {
  await expect(async () => expect(await visit(origin, path)).toMatch(text instanceof RegExp ? text : new RegExp(escaped(text)))).toPass({ timeout: 10_000 });
}

export async function visitorDoesNotSee(origin: string, path: string, text: string): Promise<void> {
  await expect(async () => expect(await visit(origin, path)).not.toContain(text)).toPass({ timeout: 10_000 });
}

export async function visitorGets(origin: string, path: string, status: number): Promise<void> {
  await expect(async () => expect((await fetch(origin + path, { redirect: "manual" })).status).toBe(status)).toPass({ timeout: 10_000 });
}

export const visit = async (origin: string, path: string) => (await fetch(origin + path)).text();
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What says which theme a loaded page has: its own markup, the theme stylesheet that applied to it, and what that stylesheet does. */
export const themeShown = (page: Page) =>
  page.evaluate(() => ({
    markup: document.documentElement.dataset.theme ?? "none",
    stylesheet: getComputedStyle(document.documentElement).getPropertyValue("--kaku-theme").trim() || "none",
    ground: getComputedStyle(document.body).backgroundColor,
    font: getComputedStyle(document.body).fontFamily,
  }));

/** Fails unless the page's markup and its applied stylesheet both come from `theme`. A page that names no theme fails too. */
export async function expectTheme(page: Page, theme: string): Promise<{ ground: string; font: string }> {
  const { markup, stylesheet, ...look } = await themeShown(page);
  expect({ markup, stylesheet }, page.url()).toEqual({ markup: theme, stylesheet: theme });
  return look;
}

/** The message at the foot of the admin after an action. */
export const toast = (page: Page, text: string | RegExp) => expect(page.locator(".toast", { hasText: text }).last()).toBeVisible();

/** Opens the "…" menu of the row that holds a title and picks an item. */
export async function rowAction(page: Page, title: string, action: string): Promise<void> {
  await page.getByRole("button", { name: `More actions for ${title}` }).or(page.locator("tr, li, article", { hasText: title }).locator(".row-dots")).first().click();
  await page.getByRole("menuitem", { name: action }).click();
}

/**
 * What WebKit logs for a request to the site's own address that ends because the page is left. Playwright reports the
 * line as a page error even when the code handles the failure; one that is not handled is reported as "Load failed" too.
 */
const LEFT_MID_REQUEST = /^\/localhost:\d+\/\S* due to access control checks\.$/;

export const test = base.extend<{ site: Site; admin: Admin; noPageErrors: void }>({
  site: async ({}, use, info) => {
    const site = await startLocalSite(FIRST_PORT + info.parallelIndex * PORTS_PER_WORKER + (info.repeatEachIndex + info.retry) % PORTS_PER_WORKER);
    try {
      await use({ origin: site.origin, invites: site.invites as Site["invites"], sql: site.sql });
    } finally {
      site.stop();
    }
  },
  admin: async ({ site, context }, use) => use(await acceptInvite(context, site.origin, site.invites.owner, "Owner")),
  // A test fails when a page throws, whatever the test itself looks at.
  noPageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => void (LEFT_MID_REQUEST.test(error.message) || errors.push(`${error.message} on ${page.url()}\n${error.stack ?? ""}`)));
      await use();
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
