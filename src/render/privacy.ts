// The generated privacy policy at /privacy. Its sections follow from what is switched on: policyFacts
// reads the public settings, and everything else (the page, the admin's "What the policy covers" and
// the "Last updated" date) works from those facts, so the three cannot disagree.

import { html, type SafeHtml } from "../lib/html";
import type { FormCheckServices, PublicSettings } from "./input";
import { renderMarkdown, VIMEO_PLAYER, YOUTUBE_PLAYER } from "./markdown";
import type { PublishedEntry } from "./types";

export const PRIVACY_PATH = "/privacy";

/** What the policy has to say, worked out from the settings. */
export interface PolicyFacts {
  comments: boolean;
  contactForm: boolean;
  /** The site's AI model reads messages to find their language, and translates those in another one. */
  translatesMessages: boolean;
  newsletter: boolean;
  googleAnalytics: boolean;
  webAnalytics: boolean;
  /** Which forms Akismet and the AI model check; a form that is off is never listed. */
  akismet: { comments: boolean; messages: boolean };
  aiCheck: { comments: boolean; messages: boolean };
  cookieNotice: boolean;
  ownText: string;
}

const NO_CHECKS: FormCheckServices = { akismet: false, ai: false };

export function policyFacts(settings: PublicSettings): PolicyFacts {
  const { integrations, privacy } = settings;
  const comments = settings.reading.comments?.enabled === true;
  const contactForm = settings.email?.contactForm === true;
  const commentChecks = (comments && integrations?.checks?.comments) || NO_CHECKS;
  const messageChecks = (contactForm && integrations?.checks?.messages) || NO_CHECKS;
  return {
    comments,
    contactForm,
    // Site versions published before this field existed do not say, and translation is on by default,
    // so a missing value counts as on: the policy names a service rather than leaving it out.
    translatesMessages: contactForm && settings.email?.translateMessages !== false,
    newsletter: integrations?.newsletter === true,
    googleAnalytics: Boolean(integrations?.googleAnalyticsId),
    webAnalytics: Boolean(integrations?.webAnalyticsToken),
    akismet: { comments: commentChecks.akismet, messages: messageChecks.akismet },
    aiCheck: { comments: commentChecks.ai, messages: messageChecks.ai },
    cookieNotice: privacy?.cookieNotice === true,
    ownText: privacy?.ownText ?? "",
  };
}

/** Every setting the policy's text depends on, as one comparable value. */
const policyInputs = (settings: PublicSettings): string => JSON.stringify([policyFacts(settings), settings.general.contactEmail]);

/**
 * The public settings with the policy's date: kept while the settings behind the policy are the same,
 * and `now` once one of them changes. A rebuild for another reason therefore leaves "Last updated" alone.
 */
export function withPolicyDate(next: PublicSettings, current: PublicSettings | undefined, now: string): PublicSettings {
  if (!next.privacy) return next;
  const unchanged = current?.privacy?.updatedAt && policyInputs(current) === policyInputs(next);
  return { ...next, privacy: { ...next.privacy, updatedAt: unchanged ? current.privacy!.updatedAt : now } };
}

/** Where a visitor asks about their data: the contact page, the public address, or neither. */
export interface PolicyContact {
  pagePath: string | null;
  email: string;
}

/** Which video services the site's pages embed, and since when. Read from what is published, not from a setting. */
export interface PolicyVideos {
  youtube: boolean;
  vimeo: boolean;
  /** When the newest of the services first appeared among the pages that now embed them; null without videos. */
  since: string | null;
}

/** Bodies hold no raw HTML, so an iframe with a player's address is always an embed the renderer made. */
const embeds = (body: string, player: string): boolean => body.includes(`<iframe src="${player}`);

export function policyVideos(entries: readonly Pick<PublishedEntry, "html" | "updatedAt">[]): PolicyVideos {
  const firstWith = (player: string): string | undefined => entries.filter((entry) => embeds(entry.html.toString(), player)).map((entry) => entry.updatedAt).sort()[0];
  const youtube = firstWith(YOUTUBE_PLAYER);
  const vimeo = firstWith(VIMEO_PLAYER);
  return { youtube: youtube !== undefined, vimeo: vimeo !== undefined, since: [youtube, vimeo].filter((date) => date !== undefined).sort().at(-1) ?? null };
}

/** "comments", "messages" or "comments and messages". */
const checkedForms = (checked: { comments: boolean; messages: boolean }): string => [checked.comments ? "comments" : "", checked.messages ? "messages" : ""].filter(Boolean).join(" and ");

function spamSection(facts: PolicyFacts): SafeHtml | "" {
  if (!facts.comments && !facts.contactForm && !facts.newsletter) return "";
  const akismet = checkedForms(facts.akismet);
  const aiCheck = checkedForms(facts.aiCheck);
  return html`<h2>Spam protection</h2>
<p>Forms use Cloudflare Turnstile to tell people from bots. It looks at signals from your browser and shows no puzzle in most cases.</p>
${akismet ? html`<p>Akismet checks ${akismet} for spam. It receives your name, email address, IP address, browser details and what you wrote.</p>` : ""}
${aiCheck ? html`<p>The site’s AI model checks ${aiCheck} for spam. It receives your name and what you wrote.</p>` : ""}`;
}

function videoSection(videos: PolicyVideos): SafeHtml | "" {
  if (!videos.youtube && !videos.vimeo) return "";
  const services = [videos.youtube ? "YouTube" : "", videos.vimeo ? "Vimeo" : ""].filter(Boolean).join(" and ");
  const receivers = [videos.youtube ? "Google, which runs YouTube," : "", videos.vimeo ? "Vimeo" : ""].filter(Boolean);
  return html`<h2>Videos</h2>
<p>Some pages show videos from ${services}. When a video loads, ${receivers.join(" or ")} receives your IP address, browser details and this site’s address, and may store data in your browser.</p>`;
}

function cookieSection(facts: PolicyFacts, hasVideos: boolean): SafeHtml | "" {
  if (!facts.cookieNotice) return "";
  // The button needs the visitor script, which shows it; without scripts there is no choice to change.
  return html`<h2>Cookies</h2>
<p>The site asks once whether you accept cookies and remembers your answer in this browser.${facts.googleAnalytics ? " If you decline, Google Analytics does not load." : ""}${hasVideos ? " Videos load whichever you choose." : ""}</p>
<button type="button" class="cookie-change" data-cookie-change hidden>Change your cookie choice</button>`;
}

function yourData(contact: PolicyContact): SafeHtml {
  if (contact.pagePath) return html`<p>To see or delete what you have sent, use the <a href="${contact.pagePath}">contact page</a>.</p>`;
  if (contact.email) return html`<p>To see or delete what you have sent, write to <a href="mailto:${contact.email}">${contact.email}</a>.</p>`;
  return html`<p>To see or delete what you have sent, ask the site’s owner.</p>`;
}

function policyBody(facts: PolicyFacts, contact: PolicyContact, published: PolicyVideos, updated: SafeHtml): SafeHtml {
  const ownText = facts.ownText ? renderMarkdown(facts.ownText, () => null).html : "";
  // The owner's own text can hold a video too, on this very page.
  const videos = { ...published, youtube: published.youtube || embeds(ownText.toString(), YOUTUBE_PLAYER), vimeo: published.vimeo || embeds(ownText.toString(), VIMEO_PLAYER) };
  return html`<p>This page says what this site collects about you, why, and who else sees it.</p>
<h2>Visiting the site</h2>
<p>Pages reach you through Cloudflare, which handles your IP address and browser details to deliver the site and keep it safe.</p>
${facts.comments ? html`<h2>Comments</h2>
<p>When you leave a comment, the site keeps your name, the comment, the time, and your email address if you give one. Your email address is never shown. Your IP address is kept only as a scrambled code, used to stop spam.</p>` : ""}
${facts.contactForm ? html`<h2>Contact form</h2>
<p>When you write through the contact form, the site keeps your name, email address and message so it can answer you. Your IP address is kept only as a scrambled code, used to stop spam.${facts.translatesMessages ? " Your message may go to the site’s AI model to find its language and, if needed, translate it." : ""}</p>` : ""}
${spamSection(facts)}
${facts.newsletter ? html`<h2>Newsletter</h2>
<p>If you subscribe, your email address goes to Buttondown, which sends the newsletter. Every issue has an unsubscribe link.</p>` : ""}
${videoSection(videos)}
${facts.googleAnalytics ? html`<h2>Google Analytics</h2>
<p>This site uses Google Analytics to count visits and see which pages are read. Google receives the pages you open, your browser and device type, and your rough location. It sets cookies named _ga that last up to two years.</p>` : ""}
${facts.webAnalytics ? html`<h2>Cloudflare Web Analytics</h2>
<p>This site uses Cloudflare Web Analytics to count visits and see which pages are read. It sets no cookies.</p>` : ""}
${cookieSection(facts, videos.youtube || videos.vimeo)}
<h2>Your data</h2>
${yourData(contact)}
${ownText}
<p class="policy-updated">Last updated ${updated}</p>`;
}

/**
 * The policy as a page entry, so each theme draws it with its own page template. Themes see
 * PageContext.policyPage and leave out their author and date line, since the policy ends with its own.
 */
export function policyEntry(facts: PolicyFacts, contact: PolicyContact, videos: PolicyVideos, settingsChangedAt: string, formatDate: (iso: string) => string): PublishedEntry {
  // A first video adds a section without any setting changing, so its page's date counts as well.
  const updatedAt = videos.since && videos.since > settingsChangedAt ? videos.since : settingsChangedAt;
  return {
    id: "privacy-policy",
    type: "page",
    path: PRIVACY_PATH,
    section: null,
    title: "Privacy policy",
    subtitle: "",
    html: policyBody(facts, contact, videos, html`<time datetime="${updatedAt}">${formatDate(updatedAt)}</time>`),
    markdown: "",
    excerpt: "",
    cover: null,
    coverStyle: "none",
    pageWidth: "standard",
    seoTitle: "",
    seoDescription: "What this site collects about you, why, and who else sees it.",
    previewTitle: "",
    previewDescription: "",
    fields: {},
    tags: [],
    category: null,
    author: "",
    publishedAt: updatedAt,
    updatedAt,
    pinned: false,
    menuOrder: 0,
    readingMinutes: 1,
  };
}
