// Settings › Privacy against the real API: each service switch turns the service itself on or off, and
// switching on a service that is not set up opens its setup page instead (SettingsPrivacy mockup).

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";
import { call, signedInAs } from "./helpers";
import type { SettingsGroups } from "../src/db/settings";

const { body } = installFakeDocument();
Object.assign((globalThis as unknown as { document: object }).document, { querySelector: (selector: string) => body.querySelector(selector), querySelectorAll: () => [] });
const pushed: string[] = [];
Object.assign(globalThis, {
  history: { state: null, pushState: (_state: unknown, _title: string, url: string) => pushed.push(url), replaceState: () => undefined },
  location: { pathname: "/ctrl/settings/privacy", search: "" },
});

let apiModule: typeof import("#admin/api");
let privacy: typeof import("#admin/components/settings-privacy");
beforeAll(async () => {
  [apiModule, privacy] = await Promise.all([import("#admin/api"), import("#admin/components/settings-privacy")]);
});
afterEach(() => vi.unstubAllGlobals());

async function openPrivacyAs(email: string, before: (cookie: string) => Promise<unknown> = async () => undefined) {
  const cookie = await signedInAs(email, "owner");
  await before(cookie);
  apiModule.apiConfig.base = "/ctrl/api";
  vi.stubGlobal("fetch", (path: string, init: { method: string; body?: string }) => call(path, { method: init.method, cookie, ...(init.body ? { body: JSON.parse(init.body) as unknown } : {}) }));
  const read = async <T>(path: string) => (await (await call(`/ctrl/api${path}`, { cookie })).json()) as T;
  const tab = privacy.privacyTab(await read("/settings"), await read("/integrations"));
  const switches = (tab.element as unknown as FakeElement).querySelectorAll("input").filter((input) => input.getAttribute("role") === "switch");
  // In order: the policy, the seven services, the cookie notice.
  const service = (index: number) => switches[index + 1]!;
  return { tab, service, read, cookie };
}

const flip = (input: FakeElement, on: boolean) => {
  input.checked = on;
  input.dispatchEvent(new FakeEvent("change"));
};

describe("privacy service switches", () => {
  it("take no change while a save is on its way, as the tab is drawn again after it", async () => {
    const { tab, service } = await openPrivacyAs("privacy-locked@site.example");
    const groups = (tab.element as unknown as FakeElement).querySelectorAll(".set-group") as (FakeElement & { inert?: boolean })[];
    flip(service(0), false);
    const saving = tab.save!(new FakeElement("button") as unknown as never);
    const during = groups.map((one) => one.inert);
    await saving;
    expect([new Set(during), new Set(groups.map((one) => one.inert))]).toEqual([new Set([true]), new Set([false])]);
  });

  it("turns comments and the contact form off on the whole site", async () => {
    const { tab, service, read } = await openPrivacyAs("privacy-switches@site.example");
    flip(service(0), false);
    flip(service(1), false);
    expect(await tab.save!(new FakeElement("button") as unknown as never)).toBe(true);
    const { settings } = await read<{ settings: SettingsGroups }>("/settings");
    expect(settings.reading.comments.enabled).toBe(false);
    expect(settings.email.contactForm).toBe(false);
  });

  it("stores a service again that was stored before a later one failed", async () => {
    const { tab, service, read } = await openPrivacyAs("privacy-half@site.example");
    const save = () => tab.save!(new FakeElement("button") as unknown as never).catch(() => false);
    const start = await read<{ settings: SettingsGroups }>("/settings");
    const [comments, contactForm] = [start.settings.reading.comments.enabled, start.settings.email.contactForm];
    const working = globalThis.fetch;
    vi.stubGlobal("fetch", (path: string, init: { body?: string }) => (init.body?.includes("contactForm") ? Promise.resolve(Response.json({ error: "down", message: "Not now." }, { status: 500 })) : working(path, init as RequestInit)));
    flip(service(0), !comments);
    flip(service(1), !contactForm);
    expect(await save()).toBe(false);
    expect((await read<{ settings: SettingsGroups }>("/settings")).settings.reading.comments.enabled).toBe(!comments);
    flip(service(0), comments);
    flip(service(1), contactForm);
    expect(await save()).toBe(true);
    expect((await read<{ settings: SettingsGroups }>("/settings")).settings.reading.comments.enabled).toBe(comments);
  });

  it("asks for the setup again once a removed analytics ID is switched on in the same form", async () => {
    const { tab, service } = await openPrivacyAs("privacy-analytics@site.example", (cookie) => call("/ctrl/api/integrations/google-analytics", { method: "PUT", cookie, body: { measurementId: "G-ABCDEF1234" } }));
    const analytics = service(2);
    expect(analytics.checked).toBe(true);
    const working = globalThis.fetch;
    // A later step of the same save fails, so the form stays open.
    vi.stubGlobal("fetch", (path: string, init: RequestInit) => (path.includes("spam-ai") ? Promise.resolve(Response.json({ error: "down", message: "Not now." }, { status: 500 })) : working(path, init)));
    flip(analytics, false);
    (service(6) as FakeElement).checked = !service(6).checked;
    expect(await tab.save!(new FakeElement("button") as unknown as never).catch(() => false)).toBe(false);
    pushed.length = 0;
    flip(analytics, true);
    expect(analytics.checked).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pushed.at(-1)).toBe("/ctrl/integrations/google-analytics");
    expect((tab.element as unknown as FakeElement).textContent).toContain("Needs a measurement ID");
  });

  it("opens the setup page for a service with no key, and leaves it off", async () => {
    const { service, read } = await openPrivacyAs("privacy-setup@site.example");
    const newsletter = service(3);
    flip(newsletter, true);
    expect(newsletter.checked).toBe(false);
    // Navigation first asks whether the open screen may be left, so the address changes a moment later.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pushed.at(-1)).toBe("/ctrl/integrations/newsletter");
    expect((await read<{ newsletter: { enabled: boolean } }>("/integrations")).newsletter.enabled).toBe(false);
  });
});
