// Checks every theme runs for its own comments, contact form and support button: each theme draws
// them itself (so the shared core adds nothing), posts the field names the form handlers read, and
// stays within the public CSP. Each theme test calls themeFormChecks with its own small site.

import { expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicIntegrationSettings, PublicSupportLink, StoredComment } from "../src/render/input";
import { renderSite, type RenderedSite } from "../src/render/site";

const SUPPORT: PublicSupportLink = { provider: "kofi", url: "https://ko-fi.com/example", buttonText: "Support me", placement: "end-of-post" };

const comment = (id: string, entryId: string, overrides: Partial<StoredComment> = {}): StoredComment => ({
  id,
  entryId,
  parentId: null,
  name: `Visitor ${id}`,
  body: `Comment ${id} text.`,
  byUser: false,
  createdAt: "2026-12-19T10:00:00.000Z",
  deleted: false,
  ...overrides,
});

/**
 * The theme's site with forms on: comments close after 30 days, so the older post (p1) is closed and
 * the newer one (p2) takes comments; p2 has a reply from the author and a reply under a deleted
 * comment. A page at /contact carries the contact form.
 */
function withForms(input: BuildInput, support: PublicSupportLink | null, checks?: PublicIntegrationSettings["checks"]): BuildInput {
  const page = input.entries.find((entry) => entry.type === "page");
  if (!page) throw new Error("The theme test's site needs a page");
  return {
    ...input,
    settings: {
      ...input.settings,
      general: { ...input.settings.general, contactEmail: "hello@example.com" },
      reading: { ...input.settings.reading, comments: { ...DEFAULT_SETTINGS.reading.comments, closeAfterDays: 30 } },
      email: { contactForm: true },
      integrations: { support, ...(checks ? { checks } : {}) },
    },
    entries: [...input.entries, { ...page, entryId: "ct", publicationId: "pub-ct", path: "/contact", title: "Contact" }],
    comments: [
      comment("c1", "p2"),
      comment("c2", "p2", { parentId: "c1", name: "Alex Example", byUser: true }),
      comment("c3", "p2", { name: "", body: "", deleted: true }),
      comment("c4", "p2", { parentId: "c3" }),
      comment("c5", "p1"),
    ],
    turnstileSiteKey: "test-site-key",
  };
}

/** The site with every service on, the policy and the cookie notice, as an owner who uses it all would have it. */
function withPrivacy(input: BuildInput): BuildInput {
  const checks = { comments: { akismet: true, ai: false }, messages: { akismet: false, ai: true } };
  const forms = withForms(input, null, checks);
  return {
    ...forms,
    settings: {
      ...forms.settings,
      integrations: { support: null, checks, googleAnalyticsId: "G-TEST12345", webAnalyticsToken: "a".repeat(32), newsletter: true },
      privacy: { policy: true, ownText: "Our own words, and https://example.com/more.", cookieNotice: true, cookieText: "Cookies? <b>", updatedAt: "2026-12-20T10:00:00.000Z" },
    },
  };
}

const pageText = (site: RenderedSite, path: string): string => {
  const file = site.files.get(path);
  if (!file) throw new Error(`No page at ${path}`);
  return String(file.body);
};

const htmlPages = (site: RenderedSite): [string, string][] => [...site.files].filter(([, file]) => file.contentType.startsWith("text/html")).map(([path, file]): [string, string] => [path, String(file.body)]);

/** Registers the form checks inside a theme's describe block; `/first-post` and `/second-post` must be p1 and p2. */
export function themeFormChecks(buildInput: () => BuildInput): void {
  it("draws its own comments thread and form with the handler's field names", async () => {
    const post = pageText(await renderSite(withForms(buildInput(), SUPPORT), async () => null), "/second-post");
    expect(post.match(/id="comments"/g)?.length).toBe(1);
    expect(post).toContain(">3 comments</h2>");
    expect(post).toContain('<form class="comment-form" id="comment-form" method="post" action="/_kaku/forms/comment">');
    expect(post).toContain('<input type="hidden" name="entry_id" value="p2">');
    expect(post).toContain('name="parent_id" value="" id="reply-to-none" checked');
    for (const name of ["name", "email", "body", "website"]) expect(post, name).toContain(`name="${name}"`);
    expect(post).toContain('class="cf-turnstile form-turnstile" data-sitekey="test-site-key" data-action="comment"');
    expect(post).toContain('class="form-honeypot" aria-hidden="true"');
    expect(post).toContain('<span class="comment-badge">Author</span>');
    expect(post).toContain("Replying to a deleted comment");
    expect(post).toContain("This comment was deleted.");
    expect(post).toContain('<label class="comment-reply" for="reply-to-c1">');
    expect(post).toContain('name="parent_id" value="c1" id="reply-to-c1"');
    expect(post).not.toContain('for="reply-to-c3"');
    expect(post).toContain('<label class="comment-cancel-reply" for="reply-to-none">Cancel reply</label>');
    expect(post).toContain('id="comment-sent"');
    expect(post).toContain('id="comment-error-turnstile_failed"');
    expect(post).not.toContain("Comments are closed.");
  });

  it("keeps the comment form behind its pill, with the comments and the notices outside it", async () => {
    const post = pageText(await renderSite(withForms(buildInput(), SUPPORT), async () => null), "/second-post");
    const box = /<details class="comment-form-box">([\s\S]*?)<\/details>/.exec(post)?.[1] ?? "";
    expect(box).toContain('<summary class="comment-pill"><span class="pill-wide">Leave a comment</span><span class="pill-narrow">Read and leave comments</span></summary>');
    expect(box).toContain('id="comment-form"');
    expect(box).not.toContain("comment-list");
    expect(box).not.toContain("form-notice");
    expect(post).toContain('<section class="comments comments-folded" id="comments"');
  });

  it("marks the section of a post, a project and a tag in the menu", async () => {
    const site = await renderSite(buildInput(), async () => null);
    for (const path of ["/first-post", "/tag/walking"]) expect(pageText(site, path), path).toContain('<a href="/blog" aria-current="true">');
    expect(pageText(site, "/a-project")).toContain('<a href="/work" aria-current="true">');
  });

  it("shows the list and a closed line once a post stops taking comments", async () => {
    const post = pageText(await renderSite(withForms(buildInput(), SUPPORT), async () => null), "/first-post");
    expect(post).toContain(">1 comment</h2>");
    expect(post).toContain("Comment c5 text.");
    expect(post).toContain('<p class="comments-closed">Comments are closed.</p>');
    expect(post).not.toContain("comment-form");
  });

  it("draws the contact form on /contact only, with the public address", async () => {
    const site = await renderSite(withForms(buildInput(), SUPPORT), async () => null);
    const contact = pageText(site, "/contact");
    expect(contact.match(/id="contact-form"/g)?.length).toBe(1);
    expect(contact).toContain('action="/_kaku/forms/contact"');
    for (const name of ["name", "email", "body", "website"]) expect(contact, name).toContain(`name="${name}"`);
    expect(contact).toContain('data-action="contact"');
    expect(contact).toContain('id="message-sent"');
    expect(contact).toContain('href="mailto:hello@example.com"');
    expect(contact).not.toContain('id="comments"');
    expect(pageText(site, "/about")).not.toContain("contact-form");
    expect(pageText(site, "/second-post")).not.toContain("contact-form");
  });

  it("names the services that check each form, and what they receive, only while they are on", async () => {
    const off = await renderSite(withForms(buildInput(), SUPPORT), async () => null);
    expect(pageText(off, "/second-post")).not.toContain("form-checked-by");
    expect(pageText(off, "/contact")).toContain("Your email is used only to reply.");
    expect(pageText(off, "/contact")).not.toContain("form-checked-by");

    const checks = { comments: { akismet: true, ai: true }, messages: { akismet: false, ai: true } };
    const on = await renderSite(withForms(buildInput(), SUPPORT, checks), async () => null);
    const post = pageText(on, "/second-post");
    expect(post).toContain("Akismet checks comments for spam and receives your name, email, IP address, browser and comment.");
    expect(post).toContain("The site’s AI model checks comments for spam and receives your name and comment.");
    const contact = pageText(on, "/contact");
    expect(contact).toContain("The site’s AI model checks messages for spam and receives your name and message.");
    expect(contact).not.toContain("Akismet");
    expect(contact).toContain("Your email is used only to reply.");

    const akismetMessages = await renderSite(withForms(buildInput(), SUPPORT, { ...checks, messages: { akismet: true, ai: false } }), async () => null);
    const checkedContact = pageText(akismetMessages, "/contact");
    expect(checkedContact).toContain("Akismet checks messages for spam and receives your name, email, IP address, browser and message.");
    expect(checkedContact).not.toContain("Your email is used only to reply.");
  });

  it("ends posts with the support button only when it is on and set to end posts", async () => {
    const on = await renderSite(withForms(buildInput(), SUPPORT), async () => null);
    expect(pageText(on, "/second-post")).toContain('<a class="support-link support-kofi" href="https://ko-fi.com/example" rel="noopener">Support me</a>');
    expect(pageText(on, "/about")).not.toContain("support-link");
    const off = await renderSite(withForms(buildInput(), null), async () => null);
    expect(pageText(off, "/second-post")).not.toContain("support-link");
    const blockOnly = await renderSite(withForms(buildInput(), { ...SUPPORT, placement: "block-only" }), async () => null);
    expect(pageText(blockOnly, "/second-post")).not.toContain("support-link");
  });

  it("draws the privacy policy in its own page template, with the footer link and the cookie notice on every page", async () => {
    const site = await renderSite(withPrivacy(buildInput()), async () => null);
    const policy = pageText(site, "/privacy");
    for (const heading of ["Comments", "Contact form", "Spam protection", "Newsletter", "Google Analytics", "Cloudflare Web Analytics", "Cookies", "How long things are kept", "Your data"]) expect(policy, heading).toContain(`<h2>${heading}</h2>`);
    expect(policy).toContain('Our own words, and <a href="https://example.com/more" rel="noopener">https://<wbr>example.<wbr>com/more</a>.');
    expect(policy.match(/dated <time/g)?.length, "one date line").toBe(1);
    expect(policy).toContain('data-cookie-change hidden');
    for (const [path, body] of [...htmlPages(site), ["/404", String(site.notFound.body)] as const]) {
      expect(body.match(/<h1[\s>]/g)?.length, `${path} h1 count`).toBe(1);
      expect(body, `${path} footer link`).toMatch(/<footer[\s\S]*<a href="\/privacy">Privacy<\/a>/);
      expect(body.match(/data-cookie-notice hidden/g)?.length, `${path} notice`).toBe(1);
      expect(body, `${path} notice text`).toContain("Cookies? &lt;b&gt; <a");
      expect(body, `${path} style attribute`).not.toMatch(/\sstyle=/);
      expect(body, `${path} script`).toMatch(/<script src="\/_kaku\/site\/[0-9a-f]+\.js" data-analytics="G-TEST12345" defer>/);
      expect(body, `${path} loads nothing from Google by itself`).not.toContain("googletagmanager");
    }
    const css = [...site.files.values()].filter((file) => file.contentType.startsWith("text/css")).map((file) => new TextDecoder().decode(file.body as Uint8Array)).join("");
    expect(css).toContain("--cookie-button-bg:");
  });

  it("has no policy, link, notice or visitor script while they are off", async () => {
    const site = await renderSite(withForms(buildInput(), null), async () => null);
    expect(site.files.has("/privacy")).toBe(false);
    for (const [path, body] of htmlPages(site)) expect(body, path).not.toMatch(/href="\/privacy"|data-cookie|data-analytics/);
  });

  it("keeps the form pages within the public CSP with one h1 each", async () => {
    const site = await renderSite(withForms(buildInput(), SUPPORT), async () => null);
    for (const [path, body] of htmlPages(site)) {
      expect(body.match(/<h1[\s>]/g)?.length, `${path} h1 count`).toBe(1);
      expect(body, `${path} style attribute`).not.toMatch(/\sstyle=/);
      expect(body, `${path} style element`).not.toMatch(/<style[\s>]/);
      expect(body.match(/<script(?![^>]*(?:type="application\/ld\+json"|src="\/_kaku\/site\/[0-9a-f]+\.js"|src="https:\/\/challenges\.cloudflare\.com\/turnstile\/))/g), `${path} script`).toBeNull();
    }
    expect(site.files.get("/second-post")?.forms).toBe(true);
    expect(site.files.get("/contact")?.forms).toBe(true);
  });
}
