import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, writeSettingsStatement } from "../src/db/settings";
import { senderFor } from "../src/forms/checks";
import { call, postForm, publishEntry, settleSite, signedInAs } from "./helpers";

const message = (fields: Record<string, string> = {}) => ({ name: "Writer", email: "writer@mail.example", body: "Hello there.", website: "", "cf-turnstile-response": "test-token", ...fields });
const location = (response: Response) => response.headers.get("Location") ?? "";
// Translation is off here: it would call Workers AI, which only runs remotely (test/checks.test.ts covers it).
const setContactForm = (contactForm: boolean) => writeSettingsStatement(env.DB, "email", { ...DEFAULT_SETTINGS.email, contactForm, translateMessages: false }, null).run();
const messagesFrom = async (email: string) => (await env.DB.prepare("SELECT name, status, email_hash, ip_hash FROM messages WHERE email = ?").bind(email).all<{ name: string; status: string; email_hash: string; ip_hash: string }>()).results;

/** The owner email arrives through the kaku-checks queue, which the test runtime delivers after a short batch wait. */
async function waitFor(check: () => Promise<boolean>): Promise<boolean> {
  for (let attempt = 0; attempt < 250; attempt++) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

describe("contact form", () => {
  it("passes the visitor's address and browser on only when Akismet checks that form", () => {
    const sender = { ip: "203.0.113.9", userAgent: "Browser" };
    const off = DEFAULT_SETTINGS.integrations;
    const messagesOnly = { ...off, akismet: { comments: false, messages: true } };
    expect(senderFor({ ...off, aiSpam: { comments: true, messages: true } }, "message", sender)).toEqual({ ip: "", userAgent: "" });
    expect(senderFor(messagesOnly, "message", sender)).toEqual(sender);
    expect(senderFor(messagesOnly, "comment", sender)).toEqual({ ip: "", userAgent: "" });
  });

  it("answers 404 while the form is off", async () => {
    await setContactForm(false);
    expect((await postForm("/_kaku/forms/contact", message())).status).toBe(404);
    await setContactForm(true);
  });

  it("stores a message with hashed address and IP, and tells the owners once", async () => {
    await setContactForm(true);
    await signedInAs("contact-owner@example.com", "owner");
    const response = await postForm("/_kaku/forms/contact", message({ email: "First@Mail.example" }));
    expect(response.status).toBe(303);
    expect(location(response)).toBe("/contact?message=sent#message-sent");
    const [stored] = await messagesFrom("first@mail.example");
    expect(stored).toMatchObject({ name: "Writer", status: "new" });
    expect(stored?.email_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored?.ip_hash).toMatch(/^[0-9a-f]{64}$/);
    const notified = await waitFor(async () => ((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'contact_message' AND to_address = 'contact-owner@example.com'").first<{ n: number }>())?.n ?? 0) === 1);
    expect(notified).toBe(true);
    // A second message within the hour sends no second email.
    await postForm("/_kaku/forms/contact", message({ email: "second@mail.example" }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'contact_message' AND to_address = 'contact-owner@example.com'").first<{ n: number }>())?.n).toBe(1);
  });

  it("drops a filled honeypot, refuses a failed bot check and bad fields, and limits each network", async () => {
    await setContactForm(true);
    expect(location(await postForm("/_kaku/forms/contact", message({ email: "bot@mail.example", website: "x" })))).toBe("/contact?message=sent#message-sent");
    expect(await messagesFrom("bot@mail.example")).toEqual([]);
    expect(location(await postForm("/_kaku/forms/contact", message({ "cf-turnstile-response": "" })))).toBe("/contact?message-error=turnstile_failed#message-error-turnstile_failed");
    expect(location(await postForm("/_kaku/forms/contact", message({ email: "" })))).toContain("message-error=invalid");
    expect(location(await postForm("/_kaku/forms/contact", message({ body: "x".repeat(5001) })))).toContain("message-error=invalid");

    const ip = "2001:db8:bbbb:2::1";
    for (let attempt = 0; attempt < 3; attempt++) expect(location(await postForm("/_kaku/forms/contact", message({ email: `limit${attempt}@mail.example` }), { ip }))).toContain("message=sent");
    expect(location(await postForm("/_kaku/forms/contact", message(), { ip }))).toContain("message-error=rate_limited");
  });

  it("treats a Turnstile answer that is not JSON, or no answer, as the form being unavailable", async () => {
    await setContactForm(true);
    for (const token of ["not-json-token", "unreachable-token"]) {
      const response = await postForm("/_kaku/forms/contact", message({ email: `${token}@mail.example`, "cf-turnstile-response": token }));
      expect(response.status, token).toBe(303);
      expect(location(response), token).toBe("/contact?message-error=unavailable#message-error-unavailable");
      expect(await messagesFrom(`${token}@mail.example`), token).toEqual([]);
    }
  });

  it("refuses cross-origin posts and bodies over 16 KB", async () => {
    await setContactForm(true);
    expect((await postForm("/_kaku/forms/contact", message(), { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await postForm("/_kaku/forms/contact", message(), { origin: null, fetchSite: "cross-site" })).status).toBe(403);
    expect((await postForm("/_kaku/forms/contact", {}, { raw: `body=${"a".repeat(17 * 1024)}` })).status).toBe(413);
  });

  it("puts the form and the Turnstile CSP on /contact only", async () => {
    await setContactForm(true);
    const owner = await signedInAs("contact-page@example.com", "owner");
    await publishEntry(owner, "page", "contact");
    await publishEntry(owner, "page", "about-us");
    await settleSite();
    const contact = await call("/contact");
    expect(contact.status).toBe(200);
    expect(contact.headers.get("Content-Security-Policy")).toContain("frame-src https://challenges.cloudflare.com");
    const html = await contact.text();
    expect(html).toContain('action="/_kaku/forms/contact"');
    expect(html).toContain('data-action="contact"');
    expect(html).toContain('id="message-sent"');
    const about = await call("/about-us");
    expect(about.headers.get("Content-Security-Policy")).not.toContain("challenges.cloudflare.com");
    expect(await about.text()).not.toContain("/_kaku/forms/contact");
  });
});

describe("message spam folder", () => {
  it("marks a message as spam and back, and keeps authors out", async () => {
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO messages (id, name, email, email_hash, body, status, created_at, ip_hash) VALUES (?, 'Sam', 'sam@mail.example', 'h', 'Hi', 'new', ?, 'ip')").bind(id, new Date().toISOString()).run();
    const editor = await signedInAs("spam-editor@example.com", "editor");
    expect((await call(`/ctrl/api/messages/${id}/spam`, { cookie: editor, body: {} })).status).toBe(200);
    expect((await env.DB.prepare("SELECT status FROM messages WHERE id = ?").bind(id).first<{ status: string }>())?.status).toBe("spam");
    expect((await call(`/ctrl/api/messages/${id}/not-spam`, { cookie: editor, body: {} })).status).toBe(200);
    expect((await env.DB.prepare("SELECT status FROM messages WHERE id = ?").bind(id).first<{ status: string }>())?.status).toBe("read");
    const author = await signedInAs("spam-author@example.com", "author");
    expect((await call(`/ctrl/api/messages/${id}/spam`, { cookie: author, body: {} })).status).toBe(403);
  });
});

describe("support link", () => {
  it("publishes only the public part of the support link as a settings operation", async () => {
    const owner = await signedInAs("support-owner@example.com", "owner");
    const saved = await call("/ctrl/api/integrations/support", { method: "PUT", cookie: owner, body: { provider: "kofi", username: "someone", buttonText: "Support me", placement: "end-of-post", enabled: true } });
    expect(saved.status).toBe(200);
    const op = await env.DB.prepare("SELECT kind, payload_json FROM site_ops ORDER BY seq DESC LIMIT 1").first<{ kind: string; payload_json: string }>();
    expect(op?.kind).toBe("settings");
    await settleSite();
    const published = await env.DB.prepare("SELECT value_json FROM published_state WHERE key = 'settings'").first<{ value_json: string }>();
    const settings = JSON.parse(published?.value_json ?? "{}") as { settings: { integrations?: unknown; email?: unknown } };
    expect(settings.settings.integrations).toMatchObject({ support: { provider: "kofi", url: "https://ko-fi.com/someone", buttonText: "Support me", placement: "end-of-post" } });
    expect(Object.keys(settings.settings.integrations as object).sort()).toEqual(["aiProvider", "checks", "support"]);
    expect(JSON.stringify(settings.settings.email)).not.toContain("notifyUserId");
  });
});
