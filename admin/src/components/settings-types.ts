// The settings groups as GET /settings returns them (src/db/settings.ts holds the server's copy),
// and what each Settings tab hands back to the screen.

export const SOCIAL_NETWORKS = ["github", "mastodon", "linkedin", "instagram", "facebook", "x", "bluesky", "threads", "tumblr", "youtube"] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

export type DateFormat = "d MMMM yyyy" | "MMMM d, yyyy" | "yyyy-MM-dd";

export interface Section {
  path: string;
  name: string;
  /** Missing in sections saved before descriptions existed. */
  description?: string;
  type: "post" | "project";
  layout: string;
  layoutOptions: Record<string, string | number>;
  perPage: number | null;
  showCovers: boolean;
  showExcerpts: boolean;
  showDates: boolean;
}

/** The share buttons in the order Settings › Reading lists them (src/db/settings.ts, SHARE_BUTTONS). */
export const SHARE_BUTTONS = ["copy", "facebook", "x", "linkedin", "bluesky", "threads", "pinterest", "reddit", "email", "native"] as const;
export type ShareButton = (typeof SHARE_BUTTONS)[number];

export interface SharingSettings {
  enabled: boolean;
  placement: "title" | "end" | "both";
  buttons: ShareButton[];
  /** Sections whose entries show no buttons; a section added later shows them. */
  hiddenSections: string[];
  pages: boolean;
}

export type HomeBlock = { kind: "intro" } | { kind: "latest"; section: string; count: number } | { kind: "projects"; section: string } | { kind: "page"; entryId: string } | { kind: "notes"; count: number };

/** What the home page shows; the server works it out for settings saved before the choice (src/db/settings.ts, homeShowsOf). */
export type HomeShows = { kind: "latest"; section: string } | { kind: "page"; entryId: string } | { kind: "mix" };

export interface SettingsGroups {
  general: {
    title: string;
    tagline: string;
    language: string;
    timeZone: string;
    dateFormat: DateFormat;
    iconMediaId: string | null;
    contactEmail: string;
    social: Partial<Record<SocialNetwork, string>>;
    ownerName: string;
    intro: string;
  };
  reading: {
    postsPerPage: number;
    readingTime: boolean;
    feedContent: "full" | "excerpt";
    /** Missing from settings saved before feeds had a size; the server treats that as 20. */
    feedItems?: 10 | 20 | 50 | 100;
    sections: Section[];
    home: HomeBlock[];
    homeShows?: HomeShows;
    comments: { enabled: boolean; closeAfterDays: 0 | 30 | 90 | 365; holdFirst: "always" | "none"; nestDepth: 0 | 2 | 3 | 4 | 5; notifyOwners: boolean };
    sharing: SharingSettings;
    /** Site search (SettingsReadingSearch mockup). */
    search: { enabled: boolean; covers: ("post" | "page" | "project")[] };
  };
  seo: {
    searchTitle: string;
    defaultDescription: string;
    shareImageMediaId: string | null;
    answerEngines: boolean;
    trainingCrawlers: boolean;
    llmsTxt: boolean;
    llmsSummary: string;
    noindex: boolean;
    googleVerification: string;
    bingVerification: string;
  };
  email: { contactForm: boolean; notifyUserId: string | null; translateMessages: boolean };
  privacy: { policy: boolean; ownText: string; cookieNotice: boolean; cookieText: string };
  security: { adminPath: string; ownerEmailCodes: boolean; requirePasskeys: boolean; newDeviceEmail: boolean; sessionIdleMinutes: number; sessionMaxHours: number };
}

export interface SettingsData {
  settings: SettingsGroups;
  /** The theme the site has: its name and the home page it sets out (themes/home.ts). */
  theme: { name: string; homeDefault: string[] };
  origin?: string | null;
  canAdopt?: boolean;
  mailFrom: string;
  policyCovers: PolicyCovers;
}

/** What the privacy policy covers now, as src/render/privacy.ts works it out. */
export interface PolicyCovers {
  comments: boolean;
  contactForm: boolean;
  newsletter: boolean;
  /** A published page embeds a YouTube or Vimeo video. */
  videos: boolean;
  googleAnalytics: boolean;
  webAnalytics: boolean;
  akismet: { comments: boolean; messages: boolean };
  aiCheck: { comments: boolean; messages: boolean };
}

/** One tab's page, and how its Save changes button stores it. Site versions has no save. */
export interface SettingsTab {
  element: HTMLElement;
  /** Resolves true once the group is stored; false when a field error or a cancelled check stopped it. */
  save?: (button: HTMLButtonElement) => Promise<boolean>;
}
