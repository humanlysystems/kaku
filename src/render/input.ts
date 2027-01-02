// The build input: everything one site version shows, read from D1 in a single read transaction and
// stored in R2 next to the site version. Rendering reads only this, so a site version never mixes two
// moments, and Make live can restore exactly what a site version showed.

import type { AiProvider, SettingsGroups, SupportLink } from "../db/settings";
import { safeUrl } from "../lib/html";
import type { UploadedFont } from "../fonts/fonts";
import type { MenuLink } from "./types";
import type { StoredProfile } from "../content/profiles";

/** An entry as published: the frozen copy stored in entry_publications.data_json. */
export interface PublicationData {
  entryId: string;
  type: "post" | "note" | "page" | "project";
  path: string;
  section: string | null;
  title: string;
  subtitle: string;
  /** The body as the editor stores it (src/content/body.ts). */
  body_json: string;
  excerpt: string;
  cover_media_id: string | null;
  seo_title: string;
  seo_description: string;
  preview_title: string;
  preview_description: string;
  fields_json: string;
  pinned: number;
  menu_order: number;
  tags: string[];
  category: string | null;
  author: string;
  /** Who wrote the entry (entries.created_by). Missing in publications made before author pages; the build fills it in. */
  author_id?: string;
  published_at: string;
  updated_at: string;
  /** When the revision it was made from was saved. That revision may be gone by now. Missing in publications of Kaku 1.0. */
  saved_at?: string;
}

export interface MediaInfo {
  id: string;
  url: string;
  alt: string;
  width: number | null;
  height: number | null;
  variants: number[];
  mime: string;
}

/**
 * The settings visitors see. `email` and `integrations` carry only their public parts (whether the
 * contact form is on; the support button and which services check the forms), never who gets mail,
 * AI settings or keys. Both are optional because site versions built before they were published do
 * not have them.
 */
export type PublicSettings = Pick<SettingsGroups, "general" | "reading" | "seo" | "appearance"> & {
  email?: PublicEmailSettings;
  integrations?: PublicIntegrationSettings;
  /** Absent in site versions built before the privacy policy existed. */
  privacy?: PublicPrivacySettings;
};

export interface PublicEmailSettings {
  contactForm: boolean;
  /** Messages in another language go to the AI model, which the privacy policy says. Absent in older site versions. */
  translateMessages?: boolean;
}

export type PublicPrivacySettings = SettingsGroups["privacy"] & {
  /** When what the policy says last changed; the Publisher sets it (src/publisher/state.ts). */
  updatedAt?: string;
};

/** The support button as themes draw it: shown only when it is on and its address is https. */
export interface PublicSupportLink {
  provider: SupportLink["provider"];
  url: string;
  buttonText: string;
  placement: SupportLink["placement"];
}

/** Which outside services check a form's text, so the form can say so before anyone sends it. */
export interface FormCheckServices {
  akismet: boolean;
  /** The site's AI model (the AI spam check). */
  ai: boolean;
}

export interface PublicIntegrationSettings {
  support: PublicSupportLink | null;
  /** Absent in site versions built before the forms named their checks. */
  checks?: { comments: FormCheckServices; messages: FormCheckServices };
  /** Whose AI model checks and translates what visitors send. Absent in site versions built before the policy named it. */
  aiProvider?: AiProvider;
  /** Cloudflare Web Analytics' site token when it is on. Absent when off, and in site versions built before it existed. */
  webAnalyticsToken?: string;
  /** Google Analytics' measurement ID when it is on. Absent when off, and in site versions built before it existed. */
  googleAnalyticsId?: string;
  /** True when the newsletter signup form shows. Absent when off, and in site versions built before it existed. */
  newsletter?: boolean;
}

/** A Cloudflare Web Analytics site token: letters and digits only, so it is safe in a script attribute. */
export const WEB_ANALYTICS_TOKEN = /^[A-Za-z0-9]{16,64}$/;

/** A Google Analytics 4 measurement ID. The strict shape keeps it safe in a script attribute and address. */
export const MEASUREMENT_ID = /^G-[A-Z0-9]{4,20}$/;

export const publicEmailSettings = (email: SettingsGroups["email"]): PublicEmailSettings => ({ contactForm: email.contactForm, translateMessages: email.translateMessages });

export function publicIntegrationSettings(integrations: SettingsGroups["integrations"]): PublicIntegrationSettings {
  const checks = {
    comments: { akismet: integrations.akismet.comments, ai: integrations.aiSpam.comments },
    messages: { akismet: integrations.akismet.messages, ai: integrations.aiSpam.messages },
  };
  // Only set fields are written, so a service that is off leaves no trace in the site version.
  const siteServices: Pick<PublicIntegrationSettings, "webAnalyticsToken" | "googleAnalyticsId" | "newsletter"> = {
    ...(WEB_ANALYTICS_TOKEN.test(integrations.webAnalyticsToken ?? "") ? { webAnalyticsToken: integrations.webAnalyticsToken } : {}),
    ...(MEASUREMENT_ID.test(integrations.googleAnalyticsId ?? "") ? { googleAnalyticsId: integrations.googleAnalyticsId } : {}),
    ...(integrations.newsletter ? { newsletter: true } : {}),
  };
  // No stored choice means Workers AI, as in activeConnection (src/ai/config.ts).
  const aiProvider = integrations.ai?.provider ?? "workers-ai";
  const support = integrations.support;
  // A switched-off link, or one whose address is not https, is never published.
  const url = support && support.enabled !== false ? safeUrl(support.url) : null;
  if (!support || !url || !url.startsWith("https://")) return { support: null, checks, aiProvider, ...siteServices };
  return { support: { provider: support.provider, url, buttonText: support.buttonText || "Support", placement: support.placement ?? "end-of-post" }, checks, aiProvider, ...siteServices };
}

/**
 * A comment as the build reads it: approved comments, plus deleted ones (with no name or text) so
 * their replies keep their place. Email addresses and IP hashes never reach the build input.
 */
export interface StoredComment {
  id: string;
  entryId: string;
  parentId: string | null;
  name: string;
  body: string;
  /** Written by a signed-in user (an owner's or editor's reply), shown with the Author badge. */
  byUser: boolean;
  createdAt: string;
  deleted: boolean;
}

export interface BuildInput {
  history?: { root: string; seq: number };
  remoteSearch?: boolean;
  appliedSeq: number;
  builtAt: string;
  origin: string;
  adminPath: string;
  settings: PublicSettings;
  menus: { header: MenuLink[]; footer: MenuLink[] };
  /** Published entries with the id of the publication each shows. */
  entries: (PublicationData & { publicationId: string })[];
  /** The public profiles of the people who wrote those entries, by user id. Missing from site versions built before profiles. */
  authors?: Record<string, StoredProfile>;
  /** Redirects added by hand or by an import, each to a path on the site or a full address. Missing from older site versions. */
  customRedirects?: { from: string; to: string }[];
  media: Record<string, MediaInfo>;
  /** Old addresses kept by the entries that used them. */
  redirects: { from: string; entryId: string }[];
  /** The names of tags that keep a slug from before codes, by slug (src/lib/term-slugs.ts). Missing from older site versions. */
  heldTagSlugs?: Record<string, string>;
  /** Comments on published posts, oldest first. Missing from site versions built before comments existed. */
  comments?: StoredComment[];
  /** Visible replies across all pages of a single reader article. */
  commentTotal?: number;
  /** When the video services that pages embed last changed, for the policy's date; the Publisher keeps it. */
  videosChangedAt?: string;
  /** Turnstile's public site key, for the forms; missing from older site versions. */
  turnstileSiteKey?: string;
  /** The fonts uploaded in Appearance › Style; missing from site versions built before uploads existed. */
  fonts?: UploadedFont[];
  /**
   * The uploaded themes whose owner turned their scripts on, by theme id, read fresh at build time like
   * the fonts. Missing from site versions built before uploaded themes, which carry no scripts.
   */
  uploadedThemeScripts?: string[];
}
