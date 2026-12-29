// The generated privacy policy, the cookie notice and Google Analytics: what the policy says follows
// what is on, the visitor's answer decides whether Google Analytics loads, and the API guards both.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, readSettings } from "../src/db/settings";
import { runVisitorScript, VISITOR_SCRIPT, type VisitorElement, type VisitorPage } from "../src/lib/visitor-script";
import type { PublicSettings } from "../src/render/input";
import { publishedVideos, type VideoServices } from "../src/render/videos";
import { readBuildInput } from "../src/publisher/build";
import { buildInputKey, versionListKey } from "../src/publisher/version";
import { randomId } from "../src/lib/crypto";
import { type PolicyContact, policyEntry, policyFacts, withPolicyDate } from "../src/render/privacy";
import { applyOp } from "../src/publisher/state";
import type { BuildInput } from "../src/render/input";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";
import { plain } from "./body";

const NO_CHECKS = { comments: { akismet: false, ai: false }, messages: { akismet: false, ai: false } };
const NO_CONTACT: PolicyContact = { pagePath: null, email: "" };

function settings(overrides: Partial<PublicSettings> = {}): PublicSettings {
  const { general, reading, seo, appearance, privacy } = DEFAULT_SETTINGS;
  return { general, reading: { ...reading, comments: { ...reading.comments, enabled: false } }, seo, appearance, privacy, email: { contactForm: false, translateMessages: false }, integrations: { support: null, checks: NO_CHECKS }, ...overrides };
}

const withComments = { reading: DEFAULT_SETTINGS.reading };
const NO_VIDEOS: VideoServices = { youtube: false, vimeo: false };
const policyText = (value: PublicSettings, contact = NO_CONTACT, videos = NO_VIDEOS): string => policyEntry(policyFacts(value), contact, videos, "2026-12-22T00:00:00.000Z", (iso) => iso.slice(0, 10)).html.toString();
const headings = (value: PublicSettings): string[] => [...policyText(value).matchAll(/<h2>([^<]+)<\/h2>/g)].map((match) => match[1]!);

describe("what the privacy policy says", () => {
  it("says only what every site does while every service is off", () => {
    expect(headings(settings())).toEqual(["Visiting the site", "How long things are kept", "Your data"]);
  });

  it("adds each service's part while it is on", () => {
    expect(headings(settings(withComments))).toContain("Comments");
    expect(headings(settings({ email: { contactForm: true } }))).toContain("Contact form");
    expect(headings(settings({ integrations: { support: null, checks: NO_CHECKS, newsletter: true } }))).toEqual(["Visiting the site", "Spam protection", "Newsletter", "How long things are kept", "Your data"]);
    expect(headings(settings({ integrations: { support: null, checks: NO_CHECKS, googleAnalyticsId: "G-TEST12345" } }))).toContain("Google Analytics");
    expect(headings(settings({ integrations: { support: null, checks: NO_CHECKS, webAnalyticsToken: "a".repeat(32) } }))).toContain("Cloudflare Web Analytics");
    expect(headings(settings({ privacy: { ...DEFAULT_SETTINGS.privacy, cookieNotice: true } }))).toContain("Cookies");
  });

  it("says how long only the things this site keeps are kept", () => {
    const kept = (value: PublicSettings) => [...policyText(value).matchAll(/<li>([^<]+)<\/li>/g)].map((match) => match[1]!);
    const signIns = "Attempts to sign in to the site’s admin, with part of your IP address, the approximate city and country it points to, your browser details and a scrambled code made from the email address used: one year.";
    const sessions = "Signed-in sessions in the site’s admin, with part of your IP address, the approximate city and country it points to and your browser details: until 30 days after the session ends.";
    const backups = "Backups: up to 30 more days after something is deleted from the site.";
    const hidden = "Anything sent through a form the site no longer shows: until the site’s owner deletes it.";
    const address = "The scrambled code made from your IP address when you send a form: about 30 days.";
    const erased = "A scrambled code made from your email address, when the site’s owner deletes everything you sent: one year.";
    const comments = "Comments, published or waiting for approval: until you ask for them to be deleted, or the site’s owner deletes them.";
    const messages = "Messages: until the site’s owner deletes them.";
    expect(kept(settings())).toEqual([hidden, address, erased, signIns, sessions, backups]);
    expect(kept(settings(withComments))).toEqual([comments, "Spam and deleted comments: about 30 days.", hidden, address, erased, signIns, sessions, backups]);
    expect(kept(settings({ email: { contactForm: true } }))).toEqual([messages, "Spam: about 30 days.", hidden, address, erased, signIns, sessions, backups]);
    expect(kept(settings({ ...withComments, email: { contactForm: true } }))).toEqual([comments, messages, "Spam and deleted comments: about 30 days.", address, erased, signIns, sessions, backups]);
  });

  it("says the full address waits for Akismet only where Akismet checks", () => {
    const waits = "The full address waits in a queue until Akismet has checked what you sent, and is then dropped.";
    const both = { ...withComments, email: { contactForm: true } };
    const times = (value: PublicSettings) => policyText(value).split(waits).length - 1;
    expect(times(settings(both))).toBe(0);
    expect(times(settings({ ...both, integrations: { support: null, checks: { ...NO_CHECKS, messages: { akismet: true, ai: false } } } }))).toBe(1);
  });

  it("names each outside check only for the forms that are on", () => {
    const checks = { comments: { akismet: true, ai: false }, messages: { akismet: true, ai: true } };
    const integrations = { support: null, checks };
    expect(policyText(settings({ ...withComments, email: { contactForm: true }, integrations }))).toContain("Akismet checks comments and messages for spam.");
    const commentsOnly = policyText(settings({ ...withComments, integrations }));
    expect(commentsOnly).toContain("Akismet checks comments for spam.");
    expect(commentsOnly).not.toContain("AI model");
    expect(policyText(settings({ integrations }))).not.toContain("Akismet");
  });

  it("says a declined visitor gets no Google Analytics only when the site uses it", () => {
    const privacy = { ...DEFAULT_SETTINGS.privacy, cookieNotice: true };
    expect(policyText(settings({ privacy }))).not.toContain("Google Analytics");
    expect(policyText(settings({ privacy, integrations: { support: null, checks: NO_CHECKS, googleAnalyticsId: "G-TEST12345" } }))).toContain("If you decline, Google Analytics does not load.");
  });

  it("points at the contact page, else the public address, else the owner", () => {
    expect(policyText(settings(), { pagePath: "/contact", email: "hello@site.example" })).toContain('<a href="/contact">contact page</a>');
    expect(policyText(settings(), { pagePath: null, email: "hello@site.example" })).toContain('href="mailto:hello@site.example"');
    expect(policyText(settings())).toContain("ask the site’s owner");
  });

  it("names the video services that published pages embed", () => {
    const page = (text: string, overrides = {}) => ({ type: "page" as const, fields_json: "{}", body_json: plain(text), ...overrides });
    const youtube = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
    const vimeo = "https://vimeo.com/123456";
    expect(publishedVideos([page(`See ${youtube} for more`), page('<iframe src="https://player.vimeo.com/video/1">')])).toEqual(NO_VIDEOS);
    // A project without a page of its own never shows its body.
    expect(publishedVideos([page(vimeo, { type: "project" })])).toEqual(NO_VIDEOS);
    const videos = publishedVideos([page(youtube), page(`Words.\n\n${vimeo}`)]);
    expect(videos).toEqual({ youtube: true, vimeo: true });
    expect(policyText(settings())).not.toContain("<h2>Videos</h2>");
    expect(policyText(settings(), NO_CONTACT, videos)).toContain("videos from YouTube and Vimeo. When a video loads, Google, which runs YouTube, or Vimeo receives");
    expect(policyText(settings(), NO_CONTACT, { ...videos, youtube: false })).toContain("videos from Vimeo. When a video loads, Vimeo receives");
    const privacy = { ...DEFAULT_SETTINGS.privacy, cookieNotice: true };
    expect(policyText(settings({ privacy }), NO_CONTACT, videos)).toContain("Videos load whichever you choose.");
    expect(policyText(settings({ privacy: { ...privacy, ownText: youtube } }))).toContain("videos from YouTube.");
  });

  it("names the company that runs the AI model, and moves the date only when that text changes", () => {
    const using = (aiProvider: "openai" | "custom" | "workers-ai", contactForm = true) => settings({ email: { contactForm, translateMessages: true }, integrations: { support: null, checks: { comments: NO_CHECKS.comments, messages: { akismet: false, ai: true } }, aiProvider } });
    expect(policyText(using("openai"))).toContain("The site’s AI model, run by OpenAI, checks messages for spam.");
    expect(policyText(using("openai"))).toContain("The site’s AI model, run by OpenAI, may receive your message to find its language");
    expect(policyText(using("workers-ai"))).toContain("run by Cloudflare,");
    expect(policyText(using("custom"))).toContain("The site’s AI model checks messages for spam.");
    const first = withPolicyDate(using("openai"), undefined, "2026-01-01T00:00:00.000Z");
    expect(withPolicyDate(using("custom"), first, "2026-02-01T00:00:00.000Z").privacy?.updatedAt).toBe("2026-02-01T00:00:00.000Z");
    const unused = withPolicyDate(using("openai", false), undefined, "2026-01-01T00:00:00.000Z");
    expect(withPolicyDate(using("custom", false), unused, "2026-02-01T00:00:00.000Z").privacy?.updatedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("escapes HTML in the owner's own text", () => {
    expect(policyText(settings({ privacy: { ...DEFAULT_SETTINGS.privacy, ownText: "<script>alert(1)</script>" } }))).not.toContain("<script>");
  });

  it("moves its date only when what it says changes", () => {
    const first = withPolicyDate(settings(), undefined, "2026-01-01T00:00:00.000Z");
    expect(first.privacy?.updatedAt).toBe("2026-01-01T00:00:00.000Z");
    const renamed = withPolicyDate(settings({ general: { ...DEFAULT_SETTINGS.general, title: "Another title" } }), first, "2026-02-01T00:00:00.000Z");
    expect(renamed.privacy?.updatedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(withPolicyDate(settings({ general: { ...DEFAULT_SETTINGS.general, contactEmail: "new@site.example" } }), renamed, "2026-02-02T00:00:00.000Z").privacy?.updatedAt).toBe("2026-02-02T00:00:00.000Z");
    expect(withPolicyDate(settings(withComments), renamed, "2026-03-01T00:00:00.000Z").privacy?.updatedAt).toBe("2026-03-01T00:00:00.000Z");
  });
});

interface FakeElement extends VisitorElement {
  click(): void;
  focused: number;
}

function element(dataset: Record<string, string> = {}, hidden = false): FakeElement {
  const listeners: (() => void)[] = [];
  return { hidden, dataset, focused: 0, addEventListener: (_type, listener) => void listeners.push(listener), focus() { this.focused++; }, click: () => listeners.forEach((listener) => listener()) };
}

/** A stand-in browser page. `store` null is a browser that refuses storage. */
function visit(options: { analytics?: string; notice?: boolean; store?: Map<string, string> | null; cookie?: string }) {
  const store = options.store === undefined ? new Map<string, string>() : options.store;
  const notice = options.notice === false ? null : element({}, true);
  const [decline, accept, change] = [element({ cookieAnswer: "declined" }), element({ cookieAnswer: "accepted" }), element({}, true)];
  const loaded: string[] = [];
  const cookieWrites: string[] = [];
  const events = new Map<string, () => void>();
  const state = { reloads: 0 };
  const refuse = (): never => {
    throw new Error("Storage is blocked");
  };
  const page: VisitorPage = {
    document: {
      currentScript: element(options.analytics ? { analytics: options.analytics } : {}),
      get cookie() {
        return options.cookie ?? "";
      },
      set cookie(value: string) {
        cookieWrites.push(value);
      },
      head: { append: (script) => void loaded.push((script as { src: string }).src) },
      querySelector: () => notice,
      querySelectorAll: (selector) => (selector === "[data-cookie-answer]" ? [decline, accept] : [change]),
      createElement: () => ({ src: "", async: false }),
    },
    location: { hostname: "www.site.example", reload: () => void state.reloads++ },
    localStorage: { getItem: (key) => (store ? (store.get(key) ?? null) : refuse()), setItem: (key, value) => void (store ? store.set(key, value) : refuse()) },
    addEventListener: (type, listener) => void events.set(type, listener),
  };
  runVisitorScript(page);
  return { page, notice, decline, accept, change, loaded, cookieWrites, events, state };
}

const GOOGLE = "https://www.googletagmanager.com/gtag/js?id=G-TEST12345";

describe("the cookie notice in the browser", () => {
  it("asks first, loads Google Analytics on Accept, and does not ask again", () => {
    const store = new Map<string, string>();
    const first = visit({ analytics: "G-TEST12345", store });
    expect(first.notice?.hidden).toBe(false);
    expect(first.loaded).toEqual([]);
    first.accept.click();
    expect(first.notice?.hidden).toBe(true);
    expect(first.loaded).toEqual([GOOGLE]);
    const commands = (first.page.dataLayer ?? []).map((command) => [...(command as IArguments)]);
    expect(commands[1]).toEqual(["config", "G-TEST12345", { allow_google_signals: false, allow_ad_personalization_signals: false }]);
    const next = visit({ analytics: "G-TEST12345", store });
    expect(next.notice?.hidden).toBe(true);
    expect(next.loaded).toEqual([GOOGLE]);
  });

  it("loads nothing after Decline, on this page or the next", () => {
    const store = new Map<string, string>();
    const first = visit({ analytics: "G-TEST12345", store });
    first.decline.click();
    expect(first.notice?.hidden).toBe(true);
    expect(first.state.reloads).toBe(0);
    const next = visit({ analytics: "G-TEST12345", store });
    expect(next.notice?.hidden).toBe(true);
    expect([...first.loaded, ...next.loaded]).toEqual([]);
  });

  it("removes Google's cookies and reloads when a visitor changes Accept to Decline", () => {
    const store = new Map([["kaku-cookie-choice", "accepted"]]);
    const page = visit({ analytics: "G-TEST12345", store, cookie: "_ga=1; _ga_TEST12345=2; other=3" });
    expect(page.change.hidden).toBe(false);
    page.change.click();
    expect(page.notice?.hidden).toBe(false);
    expect(page.notice).toMatchObject({ focused: 1 });
    page.decline.click();
    expect(page.page["ga-disable-G-TEST12345"]).toBe(true);
    expect(page.cookieWrites).toContain("_ga=; Max-Age=0; path=/; domain=site.example");
    expect(page.cookieWrites).toContain("_ga_TEST12345=; Max-Age=0; path=/; domain=site.example");
    expect(page.cookieWrites.some((cookie) => cookie.startsWith("other"))).toBe(false);
    expect(page.state.reloads).toBe(1);
    expect(page.change.focused).toBe(1);
  });

  it("counts the page when a visitor changes Decline to Accept", () => {
    const page = visit({ analytics: "G-TEST12345", store: new Map([["kaku-cookie-choice", "declined"]]) });
    expect(page.page["ga-disable-G-TEST12345"]).toBe(true);
    page.change.click();
    page.accept.click();
    expect(page.page["ga-disable-G-TEST12345"]).toBe(false);
    expect(page.loaded).toEqual([GOOGLE]);
  });

  it("follows an answer given in another tab", () => {
    const store = new Map<string, string>();
    const page = visit({ analytics: "G-TEST12345", store });
    store.set("kaku-cookie-choice", "declined");
    page.events.get("storage")!();
    expect(page.notice?.hidden).toBe(true);
    expect(page.loaded).toEqual([]);
  });

  it("still closes when the browser refuses storage", () => {
    const page = visit({ analytics: "G-TEST12345", store: null });
    expect(page.notice?.hidden).toBe(false);
    page.accept.click();
    expect(page.notice?.hidden).toBe(true);
    expect(page.loaded).toEqual([GOOGLE]);
  });

  it("loads Google Analytics for everyone when the notice is off", () => {
    expect(visit({ analytics: "G-TEST12345", notice: false }).loaded).toEqual([GOOGLE]);
  });

  it("sends the browser the same function with nothing to import", () => {
    expect(VISITOR_SCRIPT).toContain("kaku-cookie-choice");
    expect(VISITOR_SCRIPT).not.toMatch(/__vite|import/);
  });
});

const savePrivacy = (cookie: string, patch: Partial<typeof DEFAULT_SETTINGS.privacy>) => call("/ctrl/api/settings/privacy", { method: "PUT", cookie, body: { ...DEFAULT_SETTINGS.privacy, ...patch } });

describe("the privacy policy on the site", () => {
  it("is off on a new install, appears at /privacy when switched on and leaves when switched off", async () => {
    const owner = await signedInAs("privacy-owner@site.example", "owner");
    await publishEntry(owner, "page", "privacy-neighbour");
    await settleSite();
    expect((await call("/privacy")).status).toBe(404);
    expect((await savePrivacy(await signedInAs("privacy-editor@site.example", "editor"), { policy: true })).status).toBe(403);

    expect((await savePrivacy(owner, { policy: true, cookieNotice: true, cookieText: "  " })).status).toBe(200);
    expect((await readSettings(env.DB, "privacy")).cookieText).toBe(DEFAULT_SETTINGS.privacy.cookieText);
    await settleSite();
    const policy = await call("/privacy");
    expect(policy.status).toBe(200);
    expect(await policy.text()).toContain("<h2>Visiting the site</h2>");
    expect(await (await call("/sitemap.xml")).text()).toContain("/privacy</loc>");
    const neighbour = await (await call("/privacy-neighbour")).text();
    expect(neighbour).toContain('<a href="/privacy">Privacy</a>');
    expect(neighbour).toContain("data-cookie-notice");

    expect((await savePrivacy(owner, {})).status).toBe(200);
    await settleSite();
    expect((await call("/privacy")).status).toBe(404);
    expect(await (await call("/privacy-neighbour")).text()).not.toMatch(/href="\/privacy"|data-cookie-notice/);
  });

  it("keeps /privacy for one owner at a time", async () => {
    const owner = await signedInAs("privacy-path@site.example", "owner");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES ('/privacy', 'exact', 'entry', 'own-page')"),
      env.DB.prepare("INSERT INTO path_holds (path, holder_kind, holder_id) VALUES ('/privacy', 'working', 'own-page')"),
    ]);
    const refused = await savePrivacy(owner, { policy: true });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("/privacy");
    expect((await readSettings(env.DB, "privacy")).policy).toBe(false);
    // Make live has restored an older copy at the address, while the entry itself has moved on.
    await env.DB.batch([
      env.DB.prepare("UPDATE path_holds SET holder_kind = 'publication', holder_id = 'old-publication' WHERE path = '/privacy'"),
      env.DB.prepare("INSERT INTO published_state (key, value_json, op_seq) VALUES ('entry:own-page', '\"old-publication\"', 0)"),
    ]);
    expect((await savePrivacy(owner, { policy: true })).status).toBe(400);
    await env.DB.prepare("DELETE FROM published_state WHERE key = 'entry:own-page'").run();
    // The page has moved: only an old publication holds the address, for its redirect.
    expect((await savePrivacy(owner, { policy: true })).status).toBe(200);
    await env.DB.batch([env.DB.prepare("DELETE FROM path_holds WHERE path = '/privacy'"), env.DB.prepare("DELETE FROM path_owners WHERE path = '/privacy'")]);
    const reading = await readSettings(env.DB, "reading");
    const section = { ...reading.sections[0]!, path: "/privacy" };
    expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie: owner, body: { ...reading, sections: [...reading.sections, section] } })).status).toBe(400);
    expect((await savePrivacy(owner, {})).status).toBe(200);
  });

  it("adds the videos part with the first video, and moves the date only then", async () => {
    const owner = await signedInAs("privacy-video@site.example", "owner");
    const edit = async (id: string, text: string) => {
      const { entry } = (await (await call(`/ctrl/api/entries/${id}`, { cookie: owner })).json()) as { entry: { version: number } };
      const { version } = (await (await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie: owner, body: { version: entry.version, title: "Film", slug: "film-page", body_json: plain(text) } })).json()) as { version: number };
      expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie: owner, body: { version } })).status).toBe(200);
      await settleSite();
      const body = await (await call("/privacy")).text();
      return { videos: body.includes("<h2>Videos</h2>"), date: /Last updated <time datetime="([^"]+)"/.exec(body)?.[1] };
    };
    const covered = async () => ((await (await call("/ctrl/api/settings", { cookie: owner })).json()) as { policyCovers: { videos: boolean } }).policyCovers.videos;
    expect((await savePrivacy(owner, { policy: true })).status).toBe(200);
    const id = await publishEntry(owner, "page", "film-page");
    const before = await edit(id, "No video.");
    expect([before.videos, await covered()]).toEqual([false, false]);
    const added = await edit(id, "https://vimeo.com/123456");
    expect([added.videos, await covered()]).toEqual([true, true]);
    expect(added.date! > before.date!).toBe(true);
    const edited = await edit(id, "Other words.\n\nhttps://vimeo.com/123456");
    expect(edited).toEqual(added);
    const removed = await edit(id, "No video.");
    expect(removed.videos).toBe(false);
    expect(removed.date! > added.date!).toBe(true);
    expect((await savePrivacy(owner, {})).status).toBe(200);
  });

  it("refuses Make live for a version whose own page would replace the policy", async () => {
    const owner = await signedInAs("privacy-restore@site.example", "owner");
    // The version's page is an entry that still exists: one deleted for good stays off the site and is no conflict.
    const { id: entryId } = (await (await call("/ctrl/api/entries", { cookie: owner, body: { type: "page" } })).json()) as { id: string };
    const version = async (path: string) => {
      const id = randomId();
      const reading = { sections: [] };
      await env.MEDIA.put(buildInputKey(id), JSON.stringify({ adminPath: "/ctrl", settings: { reading }, entries: [{ entryId, path }] }));
      await env.MEDIA.put(versionListKey(id), "{}");
      await env.DB.prepare("INSERT INTO site_versions (id, generation, list_key, build_input_key, applied_seq, status, started_at) VALUES (?, 0, ?, ?, 0, 'replaced', ?)").bind(id, versionListKey(id), buildInputKey(id), new Date().toISOString()).run();
      return id;
    };
    const conflicting = await version("/privacy");
    expect((await savePrivacy(owner, { policy: true })).status).toBe(200);
    try {
      const refused = await call(`/ctrl/api/site-versions/${conflicting}/make-live`, { body: {}, cookie: owner });
      expect(refused.status).toBe(409);
      const refusal = (await refused.json()) as { message: string; step: string };
      expect(refusal.message).toContain("/privacy");
      expect(refusal.step).toContain("turn the privacy policy off");
    } finally {
      await savePrivacy(owner, {});
      await env.DB.prepare("DELETE FROM site_versions WHERE id = ?").bind(conflicting).run();
    }
  });

  it("makes a version live whose page at the policy's address is in the bin, and counts links there as working", async () => {
    const owner = await signedInAs("privacy-binned@site.example", "owner");
    const page = await publishEntry(owner, "page", "privacy");
    await settleSite();
    const withPage = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    const { version } = (await env.DB.prepare("SELECT version FROM entries WHERE id = ?").bind(page).first<{ version: number }>())!;
    expect((await call(`/ctrl/api/entries/${page}/unpublish`, { cookie: owner, body: { version } })).status).toBe(200);
    expect((await call(`/ctrl/api/entries/${page}`, { method: "DELETE", cookie: owner })).status).toBe(200);
    const goneLinks = async () => ((await (await call("/ctrl/api/dashboard", { cookie: owner })).json()) as { seo: { checks: { id: string; failing: number }[] } }).seo.checks.find((one) => one.id === "goneLinks")!.failing;
    const { id } = (await (await call("/ctrl/api/entries", { cookie: owner, body: { type: "page" } })).json()) as { id: string };
    const { entry } = (await (await call(`/ctrl/api/entries/${id}`, { cookie: owner })).json()) as { entry: { version: number } };
    const linking = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Our policy", marks: [{ type: "link", attrs: { href: "/privacy" } }] }] }] });
    const saved = (await (await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie: owner, body: { version: entry.version, title: "Links there", slug: "links-to-policy", body_json: linking } })).json()) as { version: number };
    expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie: owner, body: { version: saved.version } })).status).toBe(200);
    await settleSite();
    const failing = await goneLinks();
    expect((await savePrivacy(owner, { policy: true })).status).toBe(200);
    await settleSite();
    expect(await goneLinks()).toBe(failing - 1);
    expect((await call(`/ctrl/api/site-versions/${withPage!.id}/make-live`, { body: {}, cookie: owner })).status).toBe(202);
    await settleSite();
    expect(await (await call("/privacy")).text()).toContain("<h2>Visiting the site</h2>");
    expect((await savePrivacy(owner, {})).status).toBe(200);
    await settleSite();
  });

  it("keeps naming the services that receive data after an older site version is made live", async () => {
    const running = { comments: { akismet: true, ai: false }, messages: { akismet: true, ai: false } };
    const privacy = { ...DEFAULT_SETTINGS.privacy, policy: true, updatedAt: "2026-01-01T00:00:00.000Z" };
    const live = settings({ ...withComments, privacy, integrations: { support: null, checks: running, aiProvider: "gemini" } });
    // The older version was published before the privacy settings existed and before Akismet was on.
    const { privacy: _privacy, ...older } = settings({ ...withComments, integrations: { support: null, checks: NO_CHECKS, aiProvider: "openai", googleAnalyticsId: "G-REMOVED123", webAnalyticsToken: "a".repeat(32) } });
    const before = await env.DB.prepare("SELECT key, value_json, op_seq FROM published_state").all<{ key: string; value_json: string; op_seq: number }>();
    const seq = Number(before.results.find((row) => row.key === "applied_seq")!.value_json);
    const reader = {
      get: async (key: string) => (key === "settings" ? { settings: live, adminPath: "/ctrl" } : undefined),
      publicationPath: async () => null,
      buildInput: async () => ({ settings: older, adminPath: "/ctrl", entries: [], redirects: [], menus: { header: [], footer: [] } }) as unknown as BuildInput,
    };
    try {
      expect(await applyOp(env.DB, reader, { kind: "make_live", siteVersionId: "older" }, seq + 1, seq)).toBe(true);
      const row = await env.DB.prepare("SELECT value_json FROM published_state WHERE key = 'settings'").first<{ value_json: string }>();
      const { settings: restored } = JSON.parse(row!.value_json) as { settings: PublicSettings };
      expect(restored.integrations?.checks).toEqual(running);
      expect(restored.integrations?.aiProvider).toBe("gemini");
      expect(restored.privacy).toEqual(privacy);
      expect([restored.integrations?.googleAnalyticsId, restored.integrations?.webAnalyticsToken]).toEqual([undefined, undefined]);
    } finally {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM published_state"),
        ...before.results.map((row) => env.DB.prepare("INSERT INTO published_state (key, value_json, op_seq) VALUES (?, ?, ?)").bind(row.key, row.value_json, row.op_seq)),
      ]);
    }
  });

  it("names the current AI company on a site published before the name was recorded", async () => {
    const published = await env.DB.prepare("SELECT value_json FROM published_state WHERE key = 'settings'").first<{ value_json: string }>();
    const { settings: stored, ...rest } = JSON.parse(published!.value_json) as { settings: PublicSettings; adminPath: string };
    const { aiProvider: _recorded, ...integrations } = stored.integrations!;
    const write = (value: string) => env.DB.prepare("UPDATE published_state SET value_json = ? WHERE key = 'settings'").bind(value).run();
    try {
      await write(JSON.stringify({ ...rest, settings: { ...stored, integrations } }));
      expect((await readBuildInput(env)).settings.integrations?.aiProvider).toBe("workers-ai");
    } finally {
      await write(published!.value_json);
    }
  });

  it("tells the Privacy tab what the policy covers", async () => {
    const owner = await signedInAs("privacy-covers@site.example", "owner");
    const { policyCovers } = (await (await call("/ctrl/api/settings", { cookie: owner })).json()) as { policyCovers: Record<string, unknown> };
    expect(policyCovers).toMatchObject({ comments: true, contactForm: true, googleAnalytics: false, videos: false });
    const videosCovered = async () => ((await (await call("/ctrl/api/settings", { cookie: owner })).json()) as { policyCovers: { videos: boolean } }).policyCovers.videos;
    expect((await savePrivacy(owner, { ownText: "https://vimeo.com/123456" })).status).toBe(200);
    expect(await videosCovered()).toBe(true);
    expect((await savePrivacy(owner, {})).status).toBe(200);
    expect(await videosCovered()).toBe(false);
  });
});

describe("Google Analytics", () => {
  it("checks the measurement ID and widens the policy only while it is on", async () => {
    const owner = await signedInAs("google-owner@site.example", "owner");
    await publishEntry(owner, "page", "google-page");
    const save = (measurementId: string, cookie = owner) => call("/ctrl/api/integrations/google-analytics", { method: "PUT", cookie, body: { measurementId } });
    for (const wrong of ["", "UA-12345-1", 'G-ABC"><script>', "GTM-ABC123"]) expect((await save(wrong)).status, wrong).toBe(400);
    expect((await save("G-ABC123DEF4", await signedInAs("google-editor@site.example", "editor"))).status).toBe(403);
    expect((await save(" g-abc123def4 ")).status).toBe(200);
    await settleSite();
    const page = await call("/google-page");
    const csp = page.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("script-src 'self' https://www.googletagmanager.com;");
    expect(csp).toContain("connect-src 'self' https://www.googletagmanager.com https://*.google-analytics.com https://*.google.com;");
    expect(csp).not.toContain("unsafe");
    const body = await page.text();
    const script = /<script src="(\/_kaku\/site\/[0-9a-f]+\.js)" data-analytics="G-ABC123DEF4" defer>/.exec(body)?.[1];
    expect(script).toBeDefined();
    expect((await call(script!)).headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
    expect((await call("/no-such-google-page")).headers.get("Content-Security-Policy")).toContain("googletagmanager.com");

    expect((await call("/ctrl/api/integrations/google-analytics", { method: "DELETE", cookie: owner })).status).toBe(200);
    await settleSite();
    const after = await call("/google-page");
    expect(after.headers.get("Content-Security-Policy")).not.toContain("google");
    expect(await after.text()).not.toContain("data-analytics");
  });
});
