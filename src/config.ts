// Limits and fixed values from docs/design.md, in one place. Change a number here, not at a call site.

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export const DEFAULT_ADMIN_PATH = "/ctrl";
/** Where the notes list lives. Each note is under it, at /notes/<short id>. */
export const NOTES_PATH = "/notes";
/**
 * Paths that no entry, section or redirect may take, each with everything under it. The admin path
 * setting is added at run time. The notes list is generated like /search, and its pages, feed and
 * notes sit under it, so the whole subtree is held rather than the one address.
 */
export const RESERVED_PATH_PREFIXES = ["/ctrl", "/media", "/_kaku", "/.well-known", "/tag", "/author", NOTES_PATH] as const;
export const GENERATED_PATHS = [
  "/sitemap.xml",
  "/robots.txt",
  "/feed.xml",
  "/rss.xml",
  // The feed addresses WordPress and Ghost use; each redirects to /rss.xml.
  "/feed",
  "/rss",
  "/llms.txt",
  "/llms-full.txt",
  "/favicon.ico",
  "/favicon-light-32.png",
  "/favicon-dark-32.png",
  "/apple-touch-icon.png",
  // Site search: the results page the Worker answers, and the index it and the page's script read.
  "/search",
  "/search-index.json",
] as const;

/** Open admin tabs and draft previews of one browser hear about a log-out on this channel. */
export const SESSION_CHANNEL = "kaku-session";

export const SESSION = {
  cookieName: "__Host-hp_session",
  tokenBytes: 32,
  /** Minutes without activity before a session ends, and what an owner can choose instead. */
  idleMinutes: 15,
  idleMinuteChoices: [15, 30, 60, 240, 480],
  /** Hours a session lasts in all, and what an owner can choose instead. */
  maxHours: 24,
  maxHourChoices: [12, 24, 72, 168],
  /** The longest choice, stored as the expiry. The limits above end a session sooner. */
  absoluteMs: 168 * HOUR_MS,
  /** How long ago a sign-in may be for actions that need a recent one. */
  recentMs: 10 * MINUTE_MS,
  /**
   * last_seen_at is written at most this often, so reads don't turn into writes. The shortest idle
   * limit is 15 minutes, and a session can end this much earlier than the limit says. Shorter than the minute
   * between two reports of the admin's idle watch, so a report that travels faster than the last one still counts.
   */
  touchEveryMs: 45_000,
  /** Sent by the admin with requests nobody made, such as polling, which must not keep a session open. */
  backgroundHeader: "X-Kaku-Background",
  /** Who the open admin page belongs to. Tabs share the cookie, and another one may have changed who is signed in. */
  personHeader: "X-Kaku-Person",
} as const;

export const SIGN_IN_CODE = { digits: 6, minResponseMs: 200, ttlMs: 10 * MINUTE_MS, maxAttempts: 5 } as const;
export const CHALLENGE_TTL_MS = 5 * MINUTE_MS;
export const INVITE_TTL_MS = 24 * HOUR_MS;
/** How long the link that confirms a new sign-in email works. */
export const EMAIL_CHANGE_TTL_MS = 24 * HOUR_MS;
export const OWNER_PASSKEY_GRACE_MS = 7 * DAY_MS;

/**
 * Rate limits per IP, email address or user. Most count over an hour; the public forms count over
 * ten minutes, so a visitor who trips the limit by mistake waits minutes, not an hour.
 */
export const RATE_LIMITS = {
  /**
   * Sign-in codes, per address and per network: after the third, none for 30 minutes counted from that
   * one. A network's three count whatever addresses it asks for, which stops slow probing of many.
   */
  codeRequest: { limit: 3, windowMs: 30 * MINUTE_MS, pauseAfterLast: true },
  /** Code requests that failed the bot check, per network; past this the check is not even asked. */
  botCheckFailure: { limit: 20, windowMs: HOUR_MS },
  /** Every code request that asks for the bot check, per network, whatever it answers. */
  botCheckTry: { limit: 60, windowMs: 10 * MINUTE_MS },
  /** Codes entered, invites and email changes confirmed, per network: each carries something that could be guessed. */
  signInAttempt: { limit: 20, windowMs: HOUR_MS },
  /**
   * Passkey sign-ins, per network. A passkey cannot be guessed, opening the sign-in page already asks
   * for one, and an office shares one network, so this only bounds the work a flood can cause.
   */
  passkeyAttempt: { limit: 300, windowMs: HOUR_MS },
  contactMessage: { limit: 3, windowMs: 10 * MINUTE_MS },
  /** Newsletter signups per visitor; each one is a call to Buttondown with the owner's key. */
  newsletterSignup: { limit: 3, windowMs: 10 * MINUTE_MS },
  /** Requests to change one's sign-in email; each one mails an address the person typed. */
  emailChange: { limit: 5, windowMs: HOUR_MS },
  comment: { limit: 5, windowMs: 10 * MINUTE_MS },
  /** Test connection, list models and Check key in Integrations, per user; each is a call to a provider. */
  integrationTest: { limit: 30, windowMs: HOUR_MS },
  /**
   * GraphQL queries the dashboard sends to Cloudflare, per Cloudflare account. Cloudflare allows 300
   * in 5 minutes; 20 are left for the save check in Integrations and the owner's other tools. A load
   * reserves the most it could send and gives back the rest.
   */
  cloudflareQueries: { limit: 280, windowMs: 5 * MINUTE_MS },
  /** Write with AI requests per signed-in user; each one is a paid call to the owner's provider. */
  aiWrite: { limit: 60, windowMs: HOUR_MS },
  /** Uploaded files per person and per network. The sized copies of a picture are not counted: a file has a fixed set of them. */
  upload: { limit: 300, windowMs: HOUR_MS },
  /** Publish, unpublish, schedule and make-live calls; each one starts a site build. */
  publish: { limit: 120, windowMs: HOUR_MS },
  /** Draft and theme previews and Make live questions per signed-in user; each one reads the site's entries and draws from them. Room to look at several pages of every built-in theme within the hour. */
  preview: { limit: 300, windowMs: HOUR_MS },
  /** Audit rows for refused requests, per network or user; past this they are refused without a row. */
  refusalRecord: { limit: 20, windowMs: HOUR_MS },
  /** Wrong sign-in codes per address. Past this, codes stop working for the address until the window clears (NIST SP 800-63B: at most 100 failures). */
  codeFailure: { limit: 100, windowMs: 30 * DAY_MS },
  /** Site searches per visitor network. Each search reads the whole index, so anonymous callers are capped. */
  search: { limit: 60, windowMs: MINUTE_MS },
  /** Per network, on cache misses only. Whole-site downloads use a separate budget. */
  publicRender: { limit: 240, windowMs: MINUTE_MS },
  publicExport: { limit: 12, windowMs: MINUTE_MS },
} as const;
export type RateLimitName = keyof typeof RATE_LIMITS;

export const MEDIA_LIMITS = {
  /** How many texts a retry of failed alt text may say the file could have. */
  altTextsKnown: 10,
  maxBytes: 10 * 1024 * 1024,
  /** Older pictures checked in one request (src/media/repair.ts). */
  checkedPerRequest: 5,
  maxDimension: 8000,
  maxFrames: 300,
  maxTotalPixels: 100_000_000,
  variantWidths: [2000, 1200, 600],
} as const;

/** A gallery block in a post or page (EditorGallery mockup). */
export const GALLERY_LIMITS = {
  images: 40,
  altChars: 300,
  captionChars: 300,
} as const;

/** Fonts the owner uploads in Appearance › Style › Your fonts (AppearanceStyleFontUpload mockup). */
export const FONT_LIMITS = {
  /** One WOFF2 file. A Latin family is 20 to 200 KB per style; this leaves room for wider character sets. */
  fileBytes: 2 * 1024 * 1024,
  families: 10,
  familyNameChars: 60,
} as const;

/**
 * A theme zip an owner uploads (docs/design.md, "Uploading a theme"). Each limit is checked on the
 * server while the zip streams in or while it unpacks (src/lib/unzip.ts), never after.
 */
export const THEME_UPLOAD_LIMITS = {
  zipBytes: 10 * 1024 * 1024,
  files: 500,
  unpackedBytes: 40 * 1024 * 1024,
  /** How many times its packed size one file may unpack to. */
  ratio: 100,
  /** SVG is left out on purpose: an SVG file can carry script. */
  extensions: ["html", "css", "js", "json", "woff2", "png", "jpg", "jpeg", "webp", "avif", "txt"],
  /** Problems one check lists before the rest are counted in one line. */
  problems: 200,
  /** A version checked but never installed is removed after this long. */
  pendingKeepMs: DAY_MS,
} as const;

/** Site search: the /search page and the index built into each site version. */
/** How much of the entries' texts a build holds in memory, in characters: far below the 128 MB a Worker has for everything. */
// The heap budget is measured in the local Worker, never inferred from
// these limits. The cache charges include an estimate for decoded objects.
const MiB = 1024 * 1024;
export const MEMORY = {
  concurrentReaders: 4,
  concurrentPreviews: 1,
  themeMetadata: MiB / 2,
  themes: 2.5 * MiB,
  routeData: 2 * MiB,
  publications: 768 * 1024,
  textFacts: 256 * 1024,
  designs: MiB / 2,
  assetNames: MiB / 2,
  htmlCopy: MiB / 4,
  // D1 serialises these rows again in transit. Budget for the publication,
  // escaped JSON, parsed body and search terms coexisting during conversion.
  conversionBatch: 48 * 1024,
  articleBatch: MiB / 8,
  exportBatch: MiB / 2,
  directoryBlock: MiB / 4,
  sweepMarks: MiB / 2,
} as const;

export const TEXT_LIMITS = {
  /** Texts as the database has them, read for the pages being drawn. */
  readChars: 1 * 1024 * 1024,
  /** The same texts drawn as HTML and as plain words. */
  drawnChars: 1 * 1024 * 1024,
} as const;

export const SEARCH_LIMITS = {
  queryChars: 100,
  /** Words read from one query; a longer query matches on its first ones. */
  queryWords: 8,
  results: 20,
  /** Words of each entry's text kept in the index, so a long post does not grow the file without bound. */
  wordsPerEntry: 2000,
  excerptChars: 240,
  /** Recent posts the results page offers when a query finds nothing (MinimalSearchEmpty mockup). */
  recentOnEmpty: 3,
} as const;

/** A post shows a contents list only when it has at least this many top-level headings (PublishContents mockup). */
export const CONTENTS_MIN_HEADINGS = 3;

export const KEEP = {
  revisionsPerEntry: 50,
  siteVersions: 20,
  siteVersionDays: 30,
  trashDays: 30,
  /** Posts, pages and projects opened with New and never saved, as WordPress keeps its auto-drafts. */
  unusedDraftDays: 7,
  /** Spam, and the name, address and text of deleted comments. */
  discardedDays: 30,
  /** The hash of the network a comment or message came from, used only to spot repeated spam. */
  networkHashDays: 30,
  auditDays: 365,
  usedCodesDays: 1,
  endedSessionsDays: 30,
  /** Sent or failed mail rows; the body is blanked as soon as the mail is sent. */
  mailOutboxDays: 1,
} as const;

export const ENTRY_LIMITS = {
  /** Tags on one post, note or project; pages have none. */
  tagsPerPost: 5,
  titleChars: 300,
  bodyChars: 500_000,
  excerptChars: 1000,
  seoTitleChars: 120,
  seoDescriptionChars: 320,
  slugChars: 120,
  /** The line under a post's cover (fields.coverCaption). */
  coverCaptionChars: 300,
} as const;

/**
 * Notes (Notes mockups). Every character counts, code included, and each break between blocks counts
 * as one (src/content/note.ts). The admin's counter turns amber at `warnLeft` characters left.
 */
export const NOTE_LIMITS = {
  chars: 500,
  warnLeft: 20,
  /** A note's address is /notes/<short id>: this many lowercase letters and digits. */
  shortIdChars: 6,
  /** The admin list's label for a note, and the title feeds, search and link previews use. */
  labelChars: 80,
  /** Notes the home page's Notes block shows when the owner has not picked a number. */
  homeCount: 3,
} as const;

/** A project's optional details (ProjectEditorPortfolio mockup). */
export const PROJECT_LIMITS = {
  kindChars: 60,
  clientChars: 120,
  roleChars: 120,
  /** Kinds used before, offered as suggestions under the Kind field. */
  kindSuggestions: 12,
} as const;

/** A post's Format in its Publish step (PublishFormatPhoto mockup). */
export const POST_FORMATS = ["standard", "photo"] as const;
export type PostFormat = (typeof POST_FORMATS)[number];

/** The public comment and contact forms (docs/design.md, "Limits, AI and comments"). */
export const FORMS = {
  /** A form post larger than this is refused before it is parsed. */
  maxBodyBytes: 16 * 1024,
  nameChars: 80,
  emailChars: 254,
  bodyChars: 5000,
  /** Items in Spam from one network that send its next one there too. One could be a mistake. */
  spamNetworkItems: 2,
  /** Items the cron re-checks per run, and how old they must be first (the request's own check had its chance). */
  recheckBatch: 20,
  recheckAfterMs: 10 * MINUTE_MS,
  /** Unchecked items older than this are left to a person rather than retried every run. */
  recheckWithinMs: 7 * DAY_MS,
  /** A cron run stops taking unchecked items after this long, so one slow provider cannot run it past its limit. */
  recheckBudgetMs: 20_000,
  /** How long a cron run holds the rows it re-checks; longer than one run's budget plus one item's checks. */
  recheckClaimMs: 2 * MINUTE_MS,
  /** Owners get at most one "comments waiting" or "new message" email per this window. */
  notifyEveryMs: HOUR_MS,
  adminPageSize: 30,
} as const;

export const LLMS_SUMMARY_CHARS = 300;
export const ADMIN_PAGE_SIZES = [10, 25, 50, 100] as const;
export const AUTOSAVE_DELAY_MS = 2_000;

export const PUBLISH = {
  /** Files a build stores at the same time: the most requests a Worker may have waiting for an answer at once. */
  uploadsAtOnce: 2,
  /** Paths per route file in a site version's list. */
  routeFilePaths: 2000,
  /** Route files held in Worker memory, in bytes. */
  routeCacheBytes: MEMORY.routeData,
  /** How long the answer to Publish waits for visitors to get it. A larger site takes longer, and the answer says so. */
  liveWaitMs: 2_500,
  /** How long one run draws before it hands over to the next: well inside the 30 seconds of CPU time an alarm has, and an operation that waits is applied in between. */
  drawMs: 15_000,
  jobLeaseMs: 2 * MINUTE_MS,
  resendAfterMs: 2 * MINUTE_MS,
  maxAttempts: 3,
  /** Nobody waits for the redraw after an update or sees it fail, so it is tried for about five hours before the Dashboard offers Retry. */
  redrawAttempts: 7,
  /** The pause after each failed attempt; the last one repeats. */
  retryAfterMs: [1, 2, 5, 15, 60, 240].map((minutes) => minutes * MINUTE_MS),
  /** At most this many redraws are recorded in the window. */
  redrawsPerWindow: 3,
  redrawWindowMs: 10 * MINUTE_MS,
  cronBatch: 20,
  /** How long a look that is being tried rests before the Publisher draws the site in it, so quick choices draw only the last. */
  prepareAfterMs: 1_500,
  /** A look nobody saved in this time is not drawn any more. */
  prepareWithinMs: 10 * MINUTE_MS,
  /** Each look can draw the whole site, so trying many of them stops doing so after this many in an hour. */
  preparedPerHour: 12,
  /** Finding the stored pages nothing uses reads the list of every kept site version, so it is done once a day and not after every build. */
  sweepEveryMs: DAY_MS,
} as const;

export const ROLES = ["owner", "editor", "author"] as const;
export type Role = (typeof ROLES)[number];

/** Your account › Profile (Account mockup). The server refuses anything past these. */
export const PROFILE_LIMITS = {
  nameChars: 100,
  bioChars: 200,
  websiteChars: 300,
  authorSlugChars: 60,
  /** The photo is square and at least this many pixels a side. */
  photoMinPixels: 400,
} as const;

/** Settings › Reading › Feeds (SettingsReadingFeeds mockup). */
export const FEED_ITEM_CHOICES = [10, 20, 50, 100] as const;
export const DEFAULT_FEED_ITEMS = 20;

/** Settings › Reading › Redirects (SettingsReadingRedirects mockup). */
export const REDIRECT_LIMITS = {
  pageSize: 25,
  /** Redirects followed when checking a new one for a loop. */
  maxHops: 20,
  urlChars: 2000,
} as const;

/** Appearance › Menus: the same limits hold for a menu an import brings in. */
export const MENU_LIMITS = {
  /** Links in one menu, nested ones included. */
  links: 40,
  labelChars: 60,
  urlChars: 500,
} as const;

/** Unsaved Appearance changes kept for theme previews: how long, how many revisions of one tab's draft, and how many drafts one person has at once. */
export const PREVIEW_DRAFTS = { keepMs: 12 * HOUR_MS, revisions: 5, perPerson: 10 } as const;

/**
 * Integrations › Import (ImportUpload to ImportDone mockups). An export file is hostile input: each
 * limit is checked on the server while the file streams in or while it is read, never after.
 */
export const IMPORT_LIMITS = {
  /** The export file (WXR, JSON, Atom or zip), counted while the upload streams in. */
  fileBytes: 25 * 1024 * 1024,
  /** Bytes a zip export may unpack to, files it may hold, and how far one file may grow when unpacked. */
  zipUnpackedBytes: 50 * 1024 * 1024,
  zipFiles: 5000,
  zipRatio: 100,
  /** Elements an XML export may nest, and hold in all. */
  xmlDepth: 64,
  xmlElements: 1_000_000,
  /** Elements one item's HTML may nest before deeper ones are read as plain text. */
  htmlDepth: 64,
  /** Posts and pages one import adds, comments it adds, and images it copies. */
  items: 5000,
  comments: 20_000,
  images: 2000,
  /** One copied image: the media upload limit, and how long the old site has to answer. */
  imageBytes: 10 * 1024 * 1024,
  imageTimeoutMs: 30_000,
  /** Work done per queue message, so each stays far inside a Worker's CPU, subrequest and D1 limits. */
  itemsPerTask: 10,
  imagesPerTask: 4,
  redirectsPerTask: 25,
  publishPerTask: 10,
  /** How long the progress screen waits between polls. */
  pollMs: 2000,
} as const;
