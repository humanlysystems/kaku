// The generated privacy policy at /privacy. Its sections follow from what is switched on: policyFacts
// reads the public settings, and everything else (the page, the admin's "What the policy covers" and
// the "Last updated" date) works from those facts, so the three cannot disagree.

import { aiModelPhrase } from "../ai/providers";
import type { AiProvider } from "../db/settings";
import { html, raw, type SafeHtml } from "../lib/html";
import type { FormCheckServices, PublicSettings } from "./input";
import { KEEP } from "../config";
import { bodyFromText } from "../content/body";
import { renderBody } from "./body";
import type { PublishedEntry } from "./types";
import { mergeVideos, type VideoServices, videosInBody } from "./videos";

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
  /** Whose AI model it is, set only while the policy mentions the model, so changing an unused one leaves the date alone. */
  aiProvider?: AiProvider;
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
  // Site versions published before this field existed do not say, and translation is on by default,
  // so a missing value counts as on: the policy names a service rather than leaving it out.
  const translatesMessages = contactForm && settings.email?.translateMessages !== false;
  return {
    comments,
    contactForm,
    translatesMessages,
    newsletter: integrations?.newsletter === true,
    googleAnalytics: Boolean(integrations?.googleAnalyticsId),
    webAnalytics: Boolean(integrations?.webAnalyticsToken),
    akismet: { comments: commentChecks.akismet, messages: messageChecks.akismet },
    aiCheck: { comments: commentChecks.ai, messages: messageChecks.ai },
    ...(translatesMessages || commentChecks.ai || messageChecks.ai ? { aiProvider: integrations?.aiProvider } : {}),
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

/** "comments", "messages" or "comments and messages". */
const checkedForms = (checked: { comments: boolean; messages: boolean }): string => [checked.comments ? "comments" : "", checked.messages ? "messages" : ""].filter(Boolean).join(" and ");

function spamSection(facts: PolicyFacts): SafeHtml | "" {
  if (!facts.comments && !facts.contactForm && !facts.newsletter) return "";
  const akismet = checkedForms(facts.akismet);
  const aiCheck = checkedForms(facts.aiCheck);
  return html`<h2>Spam protection</h2>
<p>Forms use Cloudflare Turnstile to tell people from bots. It looks at signals from your browser and shows no puzzle in most cases.</p>
${akismet ? html`<p>Akismet checks ${akismet} for spam. It receives your name, email address, IP address, browser details and what you wrote.</p>` : ""}
${aiCheck ? html`<p>${aiModelPhrase(facts.aiProvider)} checks ${aiCheck} for spam. It receives your name and what you wrote.</p>` : ""}`;
}

/** How long the full address exists is not promised: a check that fails is tried again before it is dropped. */
const addressKept = (sentToAkismet: boolean): string =>
  sentToAkismet
    ? "The site stores your IP address only as a scrambled code, used to stop spam. The full address waits in a queue until Akismet has checked what you sent, and is then dropped."
    : "Your IP address is kept only as a scrambled code, used to stop spam.";

function videoSection(videos: VideoServices): SafeHtml | "" {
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

/**
 * How long each thing the policy mentions is kept, from the same limits the daily clean-up uses. That
 * clean-up runs once a day and starts an item's 30 days on its first run, so those are "about". What a
 * form collected before it was switched off is still stored, codes included, so it is named too. Backups are D1 Time
 * Travel and the site versions and files kept for going back.
 */
function keptSection(facts: PolicyFacts): SafeHtml {
  const forms = facts.comments || facts.contactForm;
  return html`<h2>How long things are kept</h2>
<ul>
${facts.comments ? html`<li>Comments, published or waiting for approval: until you ask for them to be deleted, or the site’s owner deletes them.</li>` : ""}
${facts.contactForm ? html`<li>Messages: until the site’s owner deletes them.</li>` : ""}
${forms ? html`<li>${facts.comments ? "Spam and deleted comments" : "Spam"}: about ${KEEP.discardedDays} days.</li>` : ""}
${facts.comments && facts.contactForm ? "" : html`<li>Anything sent through a form the site no longer shows: until the site’s owner deletes it.</li>`}
<li>The scrambled code made from your IP address when you send a form: about ${KEEP.networkHashDays} days.</li>
<li>A scrambled code made from your email address, when the site’s owner deletes everything you sent: ${KEEP.auditDays === 365 ? "one year" : `${KEEP.auditDays} days`}.</li>
<li>Attempts to sign in to the site’s admin, with part of your IP address, the approximate city and country it points to, your browser details and a scrambled code made from the email address used: ${KEEP.auditDays === 365 ? "one year" : `${KEEP.auditDays} days`}.</li>
<li>Signed-in sessions in the site’s admin, with part of your IP address, the approximate city and country it points to and your browser details: until ${KEEP.endedSessionsDays} days after the session ends.</li>
<li>Backups: up to ${KEEP.siteVersionDays} more days after something is deleted from the site.</li>
</ul>`;
}

function yourData(contact: PolicyContact): SafeHtml {
  if (contact.pagePath) return html`<p>To see or delete what you have sent, use the <a href="${contact.pagePath}">contact page</a>.</p>`;
  if (contact.email) return html`<p>To see or delete what you have sent, write to <a href="mailto:${contact.email}">${contact.email}</a>.</p>`;
  return html`<p>To see or delete what you have sent, ask the site’s owner.</p>`;
}

function policyBody(facts: PolicyFacts, contact: PolicyContact, published: VideoServices, updated: SafeHtml): SafeHtml {
  const ownText = bodyFromText(facts.ownText);
  // The owner's own text can hold a video too, on this very page.
  const videos = mergeVideos(published, videosInBody(ownText));
  return html`<p>This page says what this site collects about you, why, and who else sees it.</p>
<h2>Visiting the site</h2>
<p>Pages reach you through Cloudflare, which handles your IP address and browser details to deliver the site and keep it safe.</p>
${facts.comments ? html`<h2>Comments</h2>
<p>When you leave a comment, the site keeps your name, the comment, the time, and your email address if you give one. Your email address is never shown. ${addressKept(facts.akismet.comments)}</p>` : ""}
${facts.contactForm ? html`<h2>Contact form</h2>
<p>When you write through the contact form, the site keeps your name, email address and message so it can answer you. ${addressKept(facts.akismet.messages)}${facts.translatesMessages ? ` ${aiModelPhrase(facts.aiProvider)} may receive your message to find its language and, if needed, translate it.` : ""}</p>` : ""}
${facts.comments || facts.contactForm ? html`<p>When you send a form, your browser keeps a copy of what you typed until the page opens again or you close the tab, so your text is not lost if something goes wrong. After 10 minutes it no longer puts the text back.</p>` : ""}
${spamSection(facts)}
${facts.newsletter ? html`<h2>Newsletter</h2>
<p>If you subscribe, your email address goes to Buttondown, which sends the newsletter. Every issue has an unsubscribe link.</p>` : ""}
${videoSection(videos)}
${facts.googleAnalytics ? html`<h2>Google Analytics</h2>
<p>This site uses Google Analytics to count visits and see which pages are read. Google receives the pages you open, your browser and device type, and your rough location. It sets cookies named _ga that last up to two years.</p>` : ""}
${facts.webAnalytics ? html`<h2>Cloudflare Web Analytics</h2>
<p>This site uses Cloudflare Web Analytics to count visits and see which pages are read. It sets no cookies.</p>` : ""}
${cookieSection(facts, videos.youtube || videos.vimeo)}
${keptSection(facts)}
<h2>Your data</h2>
${yourData(contact)}
${renderBody(ownText, () => null).html}
<p class="policy-updated">Last updated ${updated}</p>`;
}

/**
 * The policy as a page entry, so each theme draws it with its own page template. Themes see
 * PageContext.policyPage and leave out their author and date line, since the policy ends with its own.
 */
export function policyEntry(facts: PolicyFacts, contact: PolicyContact, videos: VideoServices, updatedAt: string, formatDate: (iso: string) => string): PublishedEntry {
  return {
    id: "privacy-policy",
    type: "page",
    path: PRIVACY_PATH,
    section: null,
    title: "Privacy policy",
    subtitle: "",
    html: policyBody(facts, contact, videos, html`<time datetime="${updatedAt}">${formatDate(updatedAt)}</time>`),
    text: "",
    onlyPhotos: false, format: "standard", firstPhoto: null, photoCount: 0, gallery: raw(""),
    excerpt: "",
    cover: null,
    photoCover: null,
    coverStyle: "none",
    coverCaption: "",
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
    contents: [],
  };
}
