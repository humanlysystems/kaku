// Settings (owners), plus Appearance (owners and editors): theme, style, menus and section layouts.
// Each group is rebuilt field by field from the request, so an unknown or mistyped field is refused
// rather than stored.

import { logFailure } from "../lib/log";
import type { ApiContext } from "./context";
import { endLapsedSessionsStatement } from "../auth/session-limits";
import { endCodeSessionsStatements } from "../auth/sessions";
import { dropAppearanceDraft, keepAppearanceDraft } from "../db/appearance-drafts";
import type { SqlCondition } from "../db/audit";
import { bodyFromText } from "../content/body";
import { LIVE_PATH_SQL } from "../content/entries";
import { menuLinkProblems, menuUrls } from "../content/menu-links";
import { adminPathTaken, policyHolds, privacyPathTaken } from "../content/paths";
import { auditFor, requireCapability, requireRecentSignIn } from "./context";
import { installDetailsRoutes } from "./install-details";
import { redirectRoutes } from "./redirects";
import { DEFAULT_FEED_ITEMS, FEED_ITEM_CHOICES, MENU_LIMITS, NOTE_LIMITS, RESERVED_PATH_PREFIXES, SESSION } from "../config";
import { warmHome } from "../publisher/serve";
import { appearanceChange, menusChange, settingsChange } from "../publisher/site-changes";
import { readerHead, visible } from "../publisher/reader-index";
import { publisherStub, sendJob, sendJobAndWait } from "../publisher/ops";
import { appearanceStyles } from "./appearance-styles";
import { DEVICE_FONTS, isKakuFont, KAKU_FONTS } from "../fonts/catalogue";
import { fontFamiliesOf } from "../fonts/fonts";
import { DEFAULT_SETTINGS, FRAME_COLOURS, PHOTO_FRAMES, type PhotoSettings, SEARCH_TYPES, type SearchSettings, holdSettings, isSettingsConflict, keepThemeChoicesStatement, readAllSettings, readSettings, readThemeChoices, uploadedFontFamilies, replaceMenuStatement, replaceSettingsStatement, settingsUnchangedStatement, type HomeBlock, type HomeShows, homeShowsOf, type Section, type SettingsGroups, SHARE_BUTTONS, type SharingSettings, SOCIAL_NETWORKS, type SocialNetwork, type ThemeKey } from "../db/settings";
import { homeFollowsTheme } from "../../themes/home";
import { fitSectionLayouts, readingInTheme, stylesIn } from "../../themes/manifests";
import { fitThemeOptions, type ThemeOptionValues } from "../render/theme-options";
import type { ThemeManifest } from "../render/types";
import { themeChoicesKey } from "../theme-upload/keys";
import { manifestForKey, pickableManifest } from "../theme-upload/store";
import { adoptAddress, canAdopt } from "../address";
import { ADDRESS_KEY, readSiteState } from "../db/site-state";
import { badRequest, conflict, json, readJson } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, type Body, bool, int, oneOf, stringList, text } from "../http/validate";
import { safeUrl } from "../lib/html";
import { isReservedPath, isValidSlug, normalizePath, PathError } from "../lib/paths";
import { publicEmailSettings, publicIntegrationSettings } from "../render/input";
import { policyFacts } from "../render/privacy";
import type { PublicationData } from "../render/input";
import { mergeVideos, publishedVideos, videosInBody } from "../render/videos";
import { senderAddress } from "../mail/outbox";
import { isInLibrary } from "../media/store";

/** A save carries each changed value twice: the new one, and the one the screen was opened with. */
const SETTINGS_BODY_BYTES = 128_000;
const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;
const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const MAX_SECTIONS = 12;
/** A section's description sits under its list title and in search results, so it stays a line or two. */
const SECTION_DESCRIPTION_MAX = 300;
/** The site summary opens llms.txt; the spec keeps it to 300 characters. */
const LLMS_SUMMARY_MAX = 300;
const POLICY_OWN_TEXT_MAX = 10_000;
/** The notice is a small card on a phone, so its text stays short. */
const COOKIE_TEXT_MAX = 300;
const SOCIAL_HANDLE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MASTODON_HANDLE = /^@[A-Za-z0-9_]{1,30}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

const CHANGED_ELSEWHERE = "Someone else changed these settings after you opened this page, so yours were not saved. Reload the page and try again.";

const sameValue = (left: unknown, right: unknown): boolean => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

/**
 * What a save asks for, laid over what is stored. A field it does not mention keeps its stored value,
 * and `was` holds the value each field had when the screen was opened: one that somebody else has
 * changed since is refused. So a tab left open never undoes a newer change without anyone noticing.
 * Two saves at the same moment are kept apart by replaceSettingsStatement.
 */
function overStored(body: Body, stored: object): Body {
  const { was, ...sent } = body;
  const current = stored as Record<string, unknown>;
  for (const [field, shown] of Object.entries(asBody(was ?? {}))) {
    if (field in sent && !sameValue(current[field], shown) && !sameValue(current[field], sent[field])) throw conflict(CHANGED_ELSEWHERE);
  }
  return { ...current, ...sent };
}

const pathField = (body: Body, field: string): string => {
  try {
    const path = normalizePath(text(body, field, { max: 120, min: 1 }));
    if (!path.startsWith("/") || path === "/") throw new PathError("root");
    return path;
  } catch (error) {
    if (error instanceof PathError) throw badRequest(`${field} must be an address such as /blog.`, { field });
    throw error;
  }
};

/**
 * A social profile is stored as a handle only; themes add the address part from a fixed table
 * (docs/design.md, "Owner profile and admin details"), so no stored value can point anywhere else.
 */
export function socialHandle(social: Body, network: SocialNetwork): string {
  const value = text(social, network, { max: 100, optional: true }).replace(/^@(?=[^@]*$)/, "");
  if (!value) return "";
  const pattern = network === "mastodon" ? MASTODON_HANDLE : SOCIAL_HANDLE;
  if (!pattern.test(value)) {
    throw badRequest(network === "mastodon" ? "Enter the Mastodon handle as @name@server." : `Enter the ${network} handle only, without the address.`, { field: `social.${network}` });
  }
  return value;
}

function general(body: Body): SettingsGroups["general"] {
  const social = asBody(body.social ?? {});
  const links: SettingsGroups["general"]["social"] = {};
  for (const network of Object.keys(social)) {
    if (!(SOCIAL_NETWORKS as readonly string[]).includes(network)) throw badRequest(`Unknown social network ${network}.`, { field: "social" });
    const value = socialHandle(social, network as SocialNetwork);
    if (value) links[network as SocialNetwork] = value;
  }
  const language = text(body, "language", { max: 35 });
  if (!LANGUAGE_TAG.test(language)) throw badRequest("language must be a language tag such as en or pt-BR.", { field: "language" });
  const timeZone = text(body, "timeZone", { max: 64 });
  try {
    new Intl.DateTimeFormat("en", { timeZone });
  } catch {
    throw badRequest("Unknown time zone.", { field: "timeZone" });
  }
  return {
    title: text(body, "title", { max: 120, min: 1 }),
    tagline: text(body, "tagline", { max: 200, optional: true }),
    language,
    timeZone,
    dateFormat: oneOf(body, "dateFormat", ["d MMMM yyyy", "MMMM d, yyyy", "yyyy-MM-dd"] as const),
    iconMediaId: body.iconMediaId == null ? null : text(body, "iconMediaId", { max: 64 }),
    contactEmail: text(body, "contactEmail", { max: 254, optional: true }).toLowerCase(),
    social: links,
    ownerName: text(body, "ownerName", { max: 120, optional: true }),
    intro: text(body, "intro", { max: 2000, optional: true }),
  };
}

function section(value: unknown): Section {
  const body = asBody(value);
  const options = asBody(body.layoutOptions ?? {});
  const layoutOptions: Section["layoutOptions"] = {};
  for (const [key, option] of Object.entries(options).slice(0, 10)) {
    if (!/^[a-zA-Z]{1,30}$/.test(key) || !(typeof option === "number" || (typeof option === "string" && option.length <= 40))) throw badRequest("Unknown layout option.", { field: "layoutOptions" });
    layoutOptions[key] = option;
  }
  const description = text(body, "description", { max: SECTION_DESCRIPTION_MAX, optional: true });
  const layout = text(body, "layout", { max: 40 });
  if (!isValidSlug(layout)) throw badRequest("Unknown layout.", { field: "layout" });
  return {
    path: pathField(body, "path"),
    name: text(body, "name", { max: 60, min: 1 }),
    // Stored only when written, so saving a section that never had one changes nothing.
    ...(description ? { description } : {}),
    type: oneOf(body, "type", ["post", "project"] as const),
    // Checked against the active theme's theme.json by fitSectionLayouts before saving.
    layout,
    layoutOptions,
    perPage: int(body, "perPage", { min: 1, max: 100, optional: true }),
    showCovers: bool(body, "showCovers", true),
    showExcerpts: bool(body, "showExcerpts", true),
    showDates: bool(body, "showDates", true),
  };
}

function homeBlock(value: unknown): SettingsGroups["reading"]["home"][number] {
  const body = asBody(value);
  const kind = oneOf(body, "kind", ["intro", "latest", "projects", "page", "notes"] as const);
  if (kind === "intro") return { kind };
  if (kind === "notes") return { kind, count: int(body, "count", { min: 1, max: 20, optional: true }) ?? NOTE_LIMITS.homeCount };
  if (kind === "page") return { kind, entryId: text(body, "entryId", { max: 64 }) };
  if (kind === "projects") return { kind, section: pathField(body, "section") };
  return { kind, section: pathField(body, "section"), count: int(body, "count", { min: 1, max: 20 }) ?? 5 };
}

/** What makes a block the same as another: Intro and Notes appear once, the rest once per section or page. */
const blockIdentity = (block: HomeBlock): string => (block.kind === "intro" || block.kind === "notes" ? block.kind : `${block.kind}:${block.kind === "page" ? block.entryId : block.section}`);

/** The home page's blocks, each at most once, so the page never shows the same list or page twice. */
function homeBlocks(value: unknown): HomeBlock[] {
  if (!Array.isArray(value) || value.length > 12) throw badRequest("home must be a list of at most 12 blocks.", { field: "home" });
  const blocks = value.map(homeBlock);
  const seen = new Set<string>();
  for (const block of blocks) {
    if (seen.has(blockIdentity(block))) throw badRequest("Each block can be on the home page once.", { field: "home" });
    seen.add(blockIdentity(block));
  }
  return blocks;
}

/**
 * What the home page shows. A client that sends no choice keeps the older meaning of the blocks
 * (homeShowsOf). The latest posts must come from a section that lists posts.
 */
function homeShows(value: unknown, home: HomeBlock[], sections: readonly Section[]): HomeShows {
  if (value === undefined) return homeShowsOf({ home });
  const body = asBody(value);
  const kind = oneOf(body, "kind", ["latest", "page", "mix"] as const);
  if (kind === "mix") return { kind };
  if (kind === "page") {
    const entryId = text(body, "entryId", { max: 64 });
    if (!entryId) throw badRequest("Choose a page for the home page.", { field: "homeShows" });
    return { kind, entryId };
  }
  const section = pathField(body, "section");
  if (!sections.some((candidate) => candidate.path === section && candidate.type === "post")) throw badRequest("Choose a section that lists posts.", { field: "homeShows" });
  return { kind, section };
}

/**
 * A static home page must be a published page; a post, a draft or an ID with no entry would leave
 * the home page empty. Only a new choice is checked, so a page unpublished later never blocks
 * saving the rest of Reading (the home page then falls back to the blocks).
 */
async function refuseHomePageThatIsNotLive(db: D1Database, next: HomeShows | undefined, stored: HomeShows | undefined): Promise<void> {
  if (next?.kind !== "page" || (stored?.kind === "page" && stored.entryId === next.entryId)) return;
  const page = await db.prepare("SELECT 1 FROM entries WHERE id = ? AND type = 'page' AND status = 'published' AND deleted_at IS NULL").bind(next.entryId).first();
  if (!page) throw badRequest("Choose a published page for the home page.", { field: "homeShows" });
}

/**
 * Share buttons. Buttons keep the fixed order of SHARE_BUTTONS whatever order they were sent in, and a
 * hidden section that no longer exists is dropped, so a later section at that address starts shown.
 */
function sharing(value: unknown, sections: readonly Section[]): SharingSettings {
  const body = asBody(value ?? DEFAULT_SETTINGS.reading.sharing);
  const buttons = stringList(body, "buttons", { maxItems: SHARE_BUTTONS.length, maxLength: 20 });
  const unknown = buttons.find((button) => !(SHARE_BUTTONS as readonly string[]).includes(button));
  if (unknown !== undefined) throw badRequest(`Unknown share button ${unknown}.`, { field: "sharing.buttons" });
  const hidden = stringList(body, "hiddenSections", { maxItems: MAX_SECTIONS, maxLength: 120 });
  return {
    enabled: bool(body, "enabled", false),
    placement: oneOf(body, "placement", ["title", "end", "both"] as const, "end"),
    buttons: SHARE_BUTTONS.filter((button) => buttons.includes(button)),
    hiddenSections: sections.filter((section) => hidden.includes(section.path)).map((section) => section.path),
    pages: bool(body, "pages", false),
  };
}

/** Site search: on or off, and which kinds of entry it covers, in a fixed order. */
function search(value: unknown): SearchSettings {
  const body = asBody(value ?? DEFAULT_SETTINGS.reading.search);
  const covers = stringList(body, "covers", { maxItems: SEARCH_TYPES.length, maxLength: 10 });
  const unknown = covers.find((type) => !(SEARCH_TYPES as readonly string[]).includes(type));
  if (unknown !== undefined) throw badRequest(`Search cannot cover ${unknown}.`, { field: "search.covers" });
  const enabled = bool(body, "enabled", true);
  // A search that covers nothing would be a search page that never finds anything.
  if (enabled && covers.length === 0) throw badRequest("Choose at least one kind of entry for search to cover, or turn site search off.", { field: "search.covers" });
  return { enabled, covers: SEARCH_TYPES.filter((type) => covers.includes(type)) };
}

function reading(body: Body, adminPath: string): SettingsGroups["reading"] {
  if (!Array.isArray(body.sections) || body.sections.length > MAX_SECTIONS) throw badRequest(`sections must be a list of at most ${MAX_SECTIONS}.`, { field: "sections" });
  const sections = body.sections.map(section);
  const paths = new Set<string>();
  for (const item of sections) {
    if (paths.has(item.path)) throw badRequest(`Two sections use ${item.path}.`, { field: "sections" });
    if (isReservedPath(item.path, adminPath)) throw badRequest(`${item.path} is reserved for the site itself.`, { field: "sections" });
    paths.add(item.path);
  }
  const home = homeBlocks(body.home);
  const comments = asBody(body.comments ?? {});
  return {
    postsPerPage: int(body, "postsPerPage", { min: 1, max: 100 }) ?? 10,
    readingTime: bool(body, "readingTime", true),
    feedContent: oneOf(body, "feedContent", ["full", "excerpt"] as const),
    feedItems: numberOf(body, "feedItems", FEED_ITEM_CHOICES, DEFAULT_FEED_ITEMS),
    sections,
    home,
    homeShows: homeShows(body.homeShows, home, sections),
    comments: {
      enabled: bool(comments, "enabled", true),
      closeAfterDays: numberOf(comments, "closeAfterDays", [0, 30, 90, 365] as const, 0),
      holdFirst: oneOf(comments, "holdFirst", ["always", "none"] as const),
      nestDepth: numberOf(comments, "nestDepth", [0, 2, 3, 4, 5] as const, 5),
      notifyOwners: bool(comments, "notifyOwners", true),
    },
    sharing: sharing(body.sharing, sections),
    search: search(body.search),
  };
}

function numberOf<T extends number>(body: Body, field: string, allowed: readonly T[], fallback: T): T {
  // Only a field left out takes the default: null is not one of the choices.
  const value = body[field] === undefined ? fallback : body[field];
  if (!(allowed as readonly unknown[]).includes(value)) throw badRequest(`${field} must be one of: ${allowed.join(", ")}.`, { field });
  return value as T;
}

function seo(body: Body): SettingsGroups["seo"] {
  const verification = (field: string) => {
    const value = text(body, field, { max: 100, optional: true });
    if (value && !/^[A-Za-z0-9_-]+$/.test(value)) throw badRequest(`${field} must be the code only.`, { field });
    return value;
  };
  return {
    searchTitle: text(body, "searchTitle", { max: 120, optional: true }),
    defaultDescription: text(body, "defaultDescription", { max: 300, optional: true }),
    shareImageMediaId: body.shareImageMediaId == null ? null : text(body, "shareImageMediaId", { max: 64 }),
    answerEngines: bool(body, "answerEngines"),
    trainingCrawlers: bool(body, "trainingCrawlers"),
    llmsTxt: bool(body, "llmsTxt", true),
    llmsSummary: text(body, "llmsSummary", { max: LLMS_SUMMARY_MAX, optional: true }),
    noindex: bool(body, "noindex"),
    googleVerification: verification("googleVerification"),
    bingVerification: verification("bingVerification"),
  };
}

/** Photos in posts (AppearanceStylePhotos mockup). Settings saved before these existed send none and get the defaults. */
function photos(value: unknown): PhotoSettings {
  const body = asBody(value ?? DEFAULT_SETTINGS.appearance.photos);
  return {
    fullScreen: bool(body, "fullScreen", true),
    frame: oneOf(body, "frame", PHOTO_FRAMES),
    frameColour: oneOf(body, "frameColour", FRAME_COLOURS),
    polaroidCaption: bool(body, "polaroidCaption", true),
  };
}

/** The fonts every theme can use. */
const SHARED_FONTS = [...Object.keys(KAKU_FONTS), ...DEVICE_FONTS];

/** The uploaded families an appearance names: its fonts that neither the theme nor Kaku has. */
function uploadedFontsChosen(value: SettingsGroups["appearance"], { fonts }: ThemeManifest): string[] {
  return fontFamiliesOf(value).filter((family) => ![...fonts.heading, ...fonts.body].includes(family) && !isKakuFont(family));
}

/**
 * Holds the save to the uploaded fonts it picks, inside its batch: a font removed between the check
 * above and the save refuses the save rather than leaving the settings naming a font that is gone.
 */
const uploadedFontsStillThere = (families: string[]): SqlCondition => ({
  sql: families.length ? families.map(() => "EXISTS (SELECT 1 FROM fonts WHERE family = ?)").join(" AND ") : "1",
  bindings: families,
});

/**
 * An appearance save that lost its batch may have lost to a removal of the very font it picks, rather
 * than to another save. That case gets a message naming the font; otherwise this returns and the
 * caller rethrows the error it had.
 */
async function refuseRemovedFont(db: D1Database, error: unknown, value: SettingsGroups["appearance"], chosenUploads: string[]): Promise<void> {
  if (!isSettingsConflict(error) || !chosenUploads.length) return;
  const uploadedNow = new Set(await uploadedFontFamilies(db));
  const removed = chosenUploads.find((family) => !uploadedNow.has(family));
  if (removed) throw badRequest(`${removed} was removed from Your fonts. Choose another font.`, { field: value.headingFont === removed ? "headingFont" : value.bodyFont === removed ? "bodyFont" : "styles" });
}

/** The options the theme declares, each with a value it lists; undefined while all are at the theme's own. */
function chosenThemeOptions(sent: unknown, { name, options = [] }: ThemeManifest): ThemeOptionValues | undefined {
  if (sent === undefined || sent === null) return undefined;
  const values = asBody(sent) as ThemeOptionValues;
  for (const [key, value] of Object.entries(values)) {
    const option = options.find((declared) => declared.name === key);
    if (!option) throw badRequest(`${name} has no option called ${key}.`, { field: "themeOptions" });
    if (!option.values.includes(value)) throw badRequest(`${option.label} takes ${option.values.join(", ")}.`, { field: "themeOptions" });
  }
  return fitThemeOptions(values, options);
}

/**
 * Theme and style. The mode and accent must be ones the chosen theme declares in theme.json, and a font
 * one of the theme's, one Kaku ships or one the owner uploaded; Appearance shows nothing else, so
 * anything outside them is a stale or hand-made request.
 */
async function appearance(body: Body, uploaded: readonly string[], db: D1Database): Promise<SettingsGroups["appearance"]> {
  const theme = text(body, "theme", { max: 100 }) as ThemeKey;
  // Bundled themes, or an installed uploaded theme at its current version; the theme cards offer nothing else.
  // The theme already saved stays allowed: making an older site version live brings back the theme
  // version it was built with, and the rest of Appearance must still save under it.
  const manifest = (await pickableManifest(db, theme)) ?? ((await readSettings(db, "appearance")).theme === theme ? await manifestForKey(db, theme) : null);
  if (!manifest) throw badRequest("That theme is not installed, or a newer version of it is. Reload Appearance and choose it again.", { field: "theme" });
  const accent = text(body, "accent", { max: 7 });
  if (!HEX_COLOUR.test(accent) || !manifest.accents.some((offered) => offered.toLowerCase() === accent.toLowerCase())) throw badRequest(`${manifest.name} offers the accents ${manifest.accents.join(", ")}.`, { field: "accent" });
  const styles = appearanceStyles(body.styles, manifest, uploaded);
  const themeOptions = chosenThemeOptions(body.themeOptions, manifest);
  return {
    theme,
    mode: oneOf(body, "mode", manifest.modes),
    accent,
    headingFont: oneOf(body, "headingFont", [...manifest.fonts.heading, ...uploaded, ...SHARED_FONTS]),
    bodyFont: oneOf(body, "bodyFont", [...manifest.fonts.body, ...uploaded, ...SHARED_FONTS]),
    textSize: oneOf(body, "textSize", ["small", "medium", "large"] as const),
    roundedImages: bool(body, "roundedImages"),
    menuPlacement: oneOf(body, "menuPlacement", ["top", "left", "right", "off"] as const),
    footerText: text(body, "footerText", { max: 300, optional: true }),
    showCredit: bool(body, "showCredit"),
    showSocial: bool(body, "showSocial"),
    textAlign: oneOf(body, "textAlign", ["left", "justify"] as const, "left"),
    photos: photos(body.photos),
    ...(styles ? { styles } : {}),
    ...(themeOptions ? { themeOptions } : {}),
  };
}

/** Requiring passkeys turns emailed codes for owners off. */
function security(body: Body): SettingsGroups["security"] {
  const adminPath = pathField(body, "adminPath");
  if (adminPath.split("/").length !== 2 || !isValidSlug(adminPath.slice(1)) || adminPath.length < 4) throw badRequest("The admin address is one word of at least 3 letters, such as /ctrl.", { field: "adminPath" });
  if (RESERVED_PATH_PREFIXES.some((prefix) => prefix !== "/ctrl" && (adminPath === prefix || adminPath.startsWith(`${prefix}/`)))) throw badRequest("That address is reserved.", { field: "adminPath" });
  const requirePasskeys = bool(body, "requirePasskeys");
  return {
    adminPath,
    ownerEmailCodes: bool(body, "ownerEmailCodes") && !requirePasskeys,
    requirePasskeys,
    newDeviceEmail: bool(body, "newDeviceEmail"),
    sessionIdleMinutes: numberOf(body, "sessionIdleMinutes", SESSION.idleMinuteChoices, SESSION.idleMinutes),
    sessionMaxHours: numberOf(body, "sessionMaxHours", SESSION.maxHourChoices, SESSION.maxHours),
  };
}

/** Email and forms. The person who gets new messages must be an active owner or editor. */
async function emailGroup(body: Body, db: D1Database): Promise<SettingsGroups["email"]> {
  const notifyUserId = body.notifyUserId == null ? null : text(body, "notifyUserId", { max: 64 });
  if (notifyUserId) {
    const person = await db.prepare("SELECT 1 FROM users WHERE id = ? AND role IN ('owner', 'editor') AND disabled_at IS NULL").bind(notifyUserId).first();
    if (!person) throw badRequest("Choose an owner or editor who can sign in.", { field: "notifyUserId" });
  }
  return { contactForm: bool(body, "contactForm"), notifyUserId, translateMessages: bool(body, "translateMessages") };
}

/** An emptied notice text goes back to the default, so the card never shows two buttons and no question. */
const privacy = (body: Body): SettingsGroups["privacy"] => ({
  policy: bool(body, "policy"),
  ownText: text(body, "ownText", { max: POLICY_OWN_TEXT_MAX, optional: true }),
  cookieNotice: bool(body, "cookieNotice"),
  cookieText: text(body, "cookieText", { max: COOKIE_TEXT_MAX, optional: true }) || DEFAULT_SETTINGS.privacy.cookieText,
});

/** The published copies that mention a video service, so the others are never read. */
async function publicationsWithVideoLinks(db: D1Database): Promise<PublicationData[]> {
  const { results } = await db
    .prepare(
      `SELECT data_json FROM entry_publications
       WHERE id IN (SELECT json_extract(value_json, '$') FROM published_state WHERE key LIKE 'entry:%')
         AND (data_json LIKE '%youtu%' OR data_json LIKE '%vimeo%')`,
    )
    .all<{ data_json: string }>();
  return results.map((row) => JSON.parse(row.data_json) as PublicationData);
}

async function readAll(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  // The sending address follows from the site's domain, so Email and forms shows it read-only.
  const settings = await readAllSettings(context.env.DB);
  // What the policy covers comes from the code that writes it, so the Privacy tab never guesses.
  let policyCovers;
  if (new URL(context.request.url).searchParams.get("policy") !== "0") {
    const live = await readerHead(context.env.DB);
    const videos = mergeVideos(
      live ? { youtube: !!(live.videos & 1), vimeo: !!(live.videos & 2) } : publishedVideos(await publicationsWithVideoLinks(context.env.DB)),
      videosInBody(bodyFromText(settings.privacy.ownText)),
    );
    const facts = policyFacts({ ...settings, email: publicEmailSettings(settings.email), integrations: publicIntegrationSettings(settings.integrations) });
    policyCovers = { ...facts, videos: videos.youtube || videos.vimeo };
  }
  // Reading offers the home page the theme sets out, and an uploaded theme is known only here.
  const { name, homeDefault } = await manifestForKey(context.env.DB, settings.appearance.theme);
  const origin = await readSiteState(context.env.DB, ADDRESS_KEY);
  return json({ settings, theme: { name, homeDefault }, policyCovers, origin, canAdopt: canAdopt(context.env, origin), mailFrom: senderAddress(origin ? new URL(origin).hostname : context.env.SITE_HOST, context.env.MAIL_DOMAIN) });
}

/**
 * What a save changed, for the audit log: the group and its changed fields, with the new value of a
 * switch, such as `security:ownerEmailCodes=true`. Other values are left out; they can be personal or secret.
 */
function savedTarget(group: string, before: object, after: object): string {
  const changed = changedFields(before, after);
  return changed.length ? `${group}:${changed.join(",")}` : group;
}

const isGroup = (value: unknown): value is object => typeof value === "object" && value !== null && !Array.isArray(value);

/** Logged with their new value, as a switch is: how long sessions stay open matters when something goes wrong. */
const SESSION_LIMIT_FIELDS: ReadonlySet<string> = new Set(["sessionIdleMinutes", "sessionMaxHours"]);

/** The changed fields, with those inside a nested group as `comments.enabled`. */
function changedFields(before: object, after: object): string[] {
  const old = before as Record<string, unknown>;
  return Object.entries(after).flatMap(([field, value]) => {
    const previous = old[field];
    if (JSON.stringify(value) === JSON.stringify(previous)) return [];
    if (isGroup(value) && isGroup(previous)) return changedFields(previous, value).map((inner) => `${field}.${inner}`);
    return typeof value === "boolean" || SESSION_LIMIT_FIELDS.has(field) ? [`${field}=${value}`] : [field];
  });
}

interface PictureCheck {
  id: string;
  field: string;
  message: string;
}

/**
 * The site icon or share image a save newly picks. Like profile photos, each is checked only when it
 * changes, so a file trashed later does not block saving the rest of the group.
 */
function pictureToCheck(group: string, before: unknown, value: unknown): PictureCheck | null {
  const pictures = { general: ["iconMediaId", "That site icon is not in Media."], seo: ["shareImageMediaId", "That share image is not in Media."] } as const;
  if (group !== "general" && group !== "seo") return null;
  const [field, message] = pictures[group];
  const next = (value as Record<string, unknown>)[field];
  if (typeof next !== "string" || !next || next === (before as Record<string, unknown>)[field]) return null;
  return { id: next, field, message };
}

async function refuseMissingPicture(db: D1Database, picture: PictureCheck | null): Promise<void> {
  if (picture && !(await isInLibrary(db, picture.id))) throw badRequest(picture.message, { field: picture.field });
}

/** Holds the save to the picked file inside its batch, so a file trashed after the check refuses the save. */
const pictureStillThere = (picture: PictureCheck | null): SqlCondition => (picture ? { sql: "EXISTS (SELECT 1 FROM media WHERE id = ? AND trashed_at IS NULL)", bindings: [picture.id] } : { sql: "1", bindings: [] });

/** Saves one settings group. Security and the admin address need a recent sign-in. */
async function saveGroup(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "settings");
  const sent = asBody(await readJson(context.request, SETTINGS_BODY_BYTES));
  const { group } = params;
  if (!group || !Object.hasOwn(DEFAULT_SETTINGS, group)) throw badRequest("Unknown settings group.");
  const held = await holdSettings(context.env.DB, group as keyof SettingsGroups);
  const before = held.value;
  const body = overStored(sent, before);
  let value: SettingsGroups[keyof SettingsGroups];
  let codesStop = false;
  let limitsChange = false;
  if (group === "general") value = general(body);
  else if (group === "reading") {
    const parsed = reading(body, context.adminPath);
    for (const item of parsed.sections) if (await policyHolds(context.env.DB, item.path)) throw badRequest(`${item.path} is the privacy policy’s address.`, { field: "sections" });
    await refuseHomePageThatIsNotLive(context.env.DB, parsed.homeShows, (before as SettingsGroups["reading"]).homeShows);
    const { theme } = await readSettings(context.env.DB, "appearance");
    value = { ...parsed, sections: fitSectionLayouts(parsed.sections, theme, await manifestForKey(context.env.DB, theme)) };
  }
  else if (group === "seo") value = seo(body);
  else if (group === "email") value = await emailGroup(body, context.env.DB);
  else if (group === "privacy") {
    const next = privacy(body);
    const taken = next.policy ? await privacyPathTaken(context.env.DB, context.adminPath) : null;
    if (taken) throw badRequest(taken, { field: "policy" });
    value = next;
  }
  else if (group === "appearance") value = await appearance(body, await uploadedFontFamilies(context.env.DB), context.env.DB);
  else if (group === "security") {
    const { user } = requireRecentSignIn(context);
    const current = before as SettingsGroups["security"];
    const next = security(body);
    // The person turning the rule on would otherwise be stopped by it at their next click.
    if (next.requirePasskeys && !current.requirePasskeys && user.passkeys === 0) throw conflict("Add a passkey in Your account first, then ask everyone else for one.");
    // A new admin address takes effect when the Publisher writes it into the next live pointer.
    value = next;
    codesStop = current.ownerEmailCodes && !next.ownerEmailCodes;
    limitsChange = current.sessionIdleMinutes !== next.sessionIdleMinutes || current.sessionMaxHours !== next.sessionMaxHours;
    const taken = await adminPathTaken(context.env.DB, next.adminPath);
    if (taken && next.adminPath !== context.adminPath) throw badRequest(taken, { field: "adminPath" });
  } else throw badRequest("Unknown settings group.");
  const picture = pictureToCheck(group, before, value);
  await refuseMissingPicture(context.env.DB, picture);
  const change = await settingsChange(context.env.DB, group as "general", value as SettingsGroups["general"], session.user.id);
  // The same hold as the Style save: the appearance group may name an uploaded font that a removal
  // deletes between the check above and this batch.
  const chosenUploads = group === "appearance" ? uploadedFontsChosen(value as SettingsGroups["appearance"], await manifestForKey(context.env.DB, (value as SettingsGroups["appearance"]).theme)) : [];
  try {
    await context.env.DB.batch([
      ...(limitsChange ? [endLapsedSessionsStatement(context.env.DB)] : []),
      replaceSettingsStatement(context.env.DB, group as "general", held.stored, value as SettingsGroups["general"], session.user.id, group === "appearance" ? uploadedFontsStillThere(chosenUploads) : pictureStillThere(picture)),
      ...change.statements,
      ...(codesStop ? endCodeSessionsStatements(context.env.DB, session.tokenHash) : []),
      auditFor(context, { action: "settings_saved", target: savedTarget(group, before, value), outcome: "done" }),
    ]);
  } catch (error) {
    if (group === "appearance") await refuseRemovedFont(context.env.DB, error, value as SettingsGroups["appearance"], chosenUploads);
    // A lost batch may have lost to the picked file being trashed rather than to another save.
    await refuseMissingPicture(context.env.DB, picture);
    throw error;
  }
  context.ctx.waitUntil(sendJob(context.env, change.jobId));
  return json({ settings: value, job: change.jobId, live: await visible(context.env.DB, change.jobId) });
}

/**
 * The stored appearance with only the styles and options its theme still has. An update can drop a swatch, a
 * part or an option; reads and saves both go through here, so what the screen shows is what its save is compared with.
 */
const withFittingStyles = ({ styles, themeOptions, ...rest }: SettingsGroups["appearance"], manifest: ThemeManifest, uploadedFonts: readonly string[]): SettingsGroups["appearance"] => {
  const fitted = stylesIn(manifest, styles, uploadedFonts);
  const options = fitThemeOptions(themeOptions, manifest.options);
  return { ...rest, ...(fitted ? { styles: fitted } : {}), ...(options ? { themeOptions: options } : {}) };
};

/** What Appearance › Menus says beside the links that do not open their page. */
const menuLinks = (context: ApiContext, menus: Iterable<unknown>, sections: { path: string }[]) =>
  menuLinkProblems(context.env, [...menus].flatMap((items) => menuUrls(items as MenuItem[])), context.env.SITE_ORIGIN, context.adminPath, sections.map(({ path }) => path));

async function readAppearance(context: ApiContext): Promise<Response> {
  requireCapability(context, "menus_theme");
  const [stored, readingSettings, generalSettings, menus, themeChoices, uploadedFonts] = await Promise.all([
    readSettings(context.env.DB, "appearance"),
    readSettings(context.env.DB, "reading"),
    readSettings(context.env.DB, "general"),
    context.env.DB.prepare("SELECT location, items_json FROM menus").all<{ location: string; items_json: string }>(),
    readThemeChoices(context.env.DB),
    uploadedFontFamilies(context.env.DB),
  ]);
  const manifest = await manifestForKey(context.env.DB, stored.theme);
  const appearanceSettings = withFittingStyles(stored, manifest, uploadedFonts);
  const menuMap: Record<string, unknown> = { header: [], footer: [] };
  for (const row of menus.results) menuMap[row.location] = JSON.parse(row.items_json);
  // Editors cannot open Settings, so they get the names of the networks and not the handles.
  const socialNetworks = SOCIAL_NETWORKS.filter((network) => generalSettings.social[network]);
  const linkProblems = await menuLinks(context, Object.values(menuMap), readingSettings.sections);
  return json({ appearance: appearanceSettings, sections: readingSettings.sections, postsPerPage: readingSettings.postsPerPage, socialNetworks, menus: menuMap, menuLinks: linkProblems, themeChoices, homeFollowsTheme: homeFollowsTheme(manifest, readingSettings) });
}

/** The most published pages the theme preview's page picker lists, after home, the sections and the newest post. */
const PREVIEW_PAGE_LIMIT = 10;

/**
 * The pages the theme preview offers to show: home, each section, the newest post and the published
 * pages in menu order. Each is published, so the preview draws it.
 */
async function previewPages(context: ApiContext): Promise<Response> {
  requireCapability(context, "menus_theme");
  const published = "e.status = 'published' AND e.deleted_at IS NULL";
  const [reading, newest, pages] = await Promise.all([
    readSettings(context.env.DB, "reading"),
    context.env.DB.prepare(`SELECT e.title, ${LIVE_PATH_SQL} AS path FROM entries e WHERE e.type = 'post' AND ${published} ORDER BY e.published_at DESC LIMIT 1`).first<{ title: string; path: string }>(),
    context.env.DB.prepare(`SELECT e.title, ${LIVE_PATH_SQL} AS path FROM entries e WHERE e.type = 'page' AND ${published} ORDER BY e.menu_order, e.title LIMIT ?`).bind(PREVIEW_PAGE_LIMIT).all<{ title: string; path: string }>(),
  ]);
  const entryPage = (row: { title: string; path: string }) => ({ label: row.title || row.path, path: row.path });
  // Appearance › Style opens its preview on the newest post: a post shows the most parts of a theme.
  return json({
    pages: [{ label: "Home", path: "/" }, ...reading.sections.map((item) => ({ label: item.name, path: item.path })), ...(newest ? [{ ...entryPage(newest), newestPost: true }] : []), ...pages.results.map(entryPage)],
  });
}

type LayoutFields = Pick<Section, "layout" | "layoutOptions" | "perPage" | "showCovers" | "showExcerpts" | "showDates">;

/**
 * The sections with the layout fields a save sends laid over `sections`. What the screen showed before
 * (`was`) is checked against `stored`: after a change of theme `sections` have that theme's layouts already.
 */
function withLayouts(sent: unknown, stored: readonly Section[], sections: readonly Section[]): Section[] {
  if (!Array.isArray(sent)) throw badRequest("sections must be a list.", { field: "sections" });
  const updates = new Map(
    sent.map((item): [string, LayoutFields] => {
      const body = asBody(item);
      const path = text(body, "path", { max: 120 });
      const before = stored.find((candidate) => candidate.path === path);
      const base = sections.find((candidate) => candidate.path === path);
      if (!before || !base) throw conflict(CHANGED_ELSEWHERE);
      overStored(body, before);
      const { layout, layoutOptions, perPage, showCovers, showExcerpts, showDates } = section(overStored({ ...body, was: undefined }, base));
      return [path, { layout, layoutOptions, perPage, showCovers, showExcerpts, showDates }];
    }),
  );
  return sections.map((item) => ({ ...item, ...updates.get(item.path) }));
}

const MENU_LOCATIONS = ["header", "footer"] as const;
type MenuLocation = (typeof MENU_LOCATIONS)[number];

interface HeldMenu {
  location: MenuLocation;
  /** The row the save replaces, for replaceMenuStatement. */
  stored: string | null;
  items: MenuItem[];
}

/** One menu a save sends as `{ items, was: { items } }`, refused when somebody else has changed it since the screen showed it. */
async function menuToSave(db: D1Database, location: MenuLocation, sent: unknown): Promise<HeldMenu> {
  const body = asBody(sent);
  const items = boundedMenu(body.items);
  const stored = (await db.prepare("SELECT items_json FROM menus WHERE location = ?").bind(location).first<{ items_json: string }>())?.items_json ?? null;
  overStored({ items, was: body.was }, { items: stored === null ? [] : JSON.parse(stored) });
  return { location, stored, items };
}

/**
 * The Appearance screen's one save, for owners and editors: theme and style, and with them the section
 * layouts (`sections`) and menus (`menus`) that changed. Everything is checked against the theme being
 * saved and stored in one transaction with one publishing operation, so either all of it is saved and
 * reaches visitors in one site version, or none of it is.
 */
async function saveAppearance(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "menus_theme");
  const db = context.env.DB;
  const { sections: sentSections, menus: sentMenus, ...sent } = asBody(await readJson(context.request, SETTINGS_BODY_BYTES));
  const [held, uploadedFonts, heldReading] = await Promise.all([holdSettings(db, "appearance"), uploadedFontFamilies(db), holdSettings(db, "reading")]);
  const heldManifest = await manifestForKey(db, held.value.theme);
  const value = await appearance(overStored(sent, withFittingStyles(held.value, heldManifest, uploadedFonts)), uploadedFonts, db);
  const manifest = await manifestForKey(db, value.theme);
  // A theme change also moves the section layouts, and a home page the owner never changed, in the same
  // save. What the owner chose in the theme being left is kept for when they return to it.
  const reading = heldReading.value;
  const switched = held.value.theme !== value.theme;
  const inTheme = switched ? readingInTheme(reading, { from: heldManifest, to: manifest, kept: (await readThemeChoices(db))[themeChoicesKey(value.theme)] }) : reading;
  const nextReading = { ...inTheme, sections: fitSectionLayouts(sentSections === undefined ? inTheme.sections : withLayouts(sentSections, reading.sections, inTheme.sections), value.theme, manifest) };
  const menuBody = asBody(sentMenus ?? {});
  const menus = await Promise.all(MENU_LOCATIONS.filter((location) => menuBody[location] !== undefined).map((location) => menuToSave(db, location, menuBody[location])));
  const readingChanged = !sameValue(nextReading, reading);
  const updatedMenus = Object.fromEntries(menus.map(({ location, items }) => [location, items]));
  const saved = { appearance: value, sections: nextReading.sections, home: nextReading.home, homeFollowsTheme: homeFollowsTheme(manifest, nextReading), menus: updatedMenus };
  const menuFeedback = async () => menus.length ? { menuLinks: await menuLinks(context, menus.map(({ items }) => items), nextReading.sections) } : {};
  // Preserve the first explicit selection for the setup guide. After that a
  // duplicate click joins the outstanding update, or confirms the current one.
  if (held.stored && !readingChanged && sameValue(value, held.value) && menus.every((menu) => sameValue(menu.items, JSON.parse(menu.stored ?? "[]")))) {
    const last = await db
      .prepare(
        `SELECT j.id, j.status, COALESCE((SELECT seq FROM reader_head WHERE id=1),v.applied_seq) >= j.op_seq AS visible
      FROM publish_jobs j LEFT JOIN site_versions v ON v.status = 'live'
      WHERE j.status != 'superseded' ORDER BY j.op_seq DESC LIMIT 1`,
      )
      .first<{ id: string; status: string; visible: number }>();
    if (last?.visible || last?.status === "building" || last?.status === "waiting") {
      return json({ ...saved, ...await menuFeedback(), live: !!last.visible, job: last.visible ? null : last.id });
    }
  }
  // A new page size changes archive addresses. Theme choices alone preserve it.
  const paginationChanged = nextReading.sections.some((item, index) => item.perPage !== reading.sections[index]?.perPage);
  const appearanceChanged = !sameValue(value, held.value) || !(readingChanged || menus.length);
  const changed = { ...(appearanceChanged ? { appearance: value } : {}), ...(readingChanged ? { reading: nextReading } : {}) };
  const change = await appearanceChange(db, { ...changed, menus: updatedMenus }, session.user.id, paginationChanged);
  const chosenUploads = uploadedFontsChosen(value, manifest);
  try {
    await db.batch([
      // The layouts were fitted to the stored theme, so a save of layouts alone still needs it to be the one read above.
      appearanceChanged ? replaceSettingsStatement(db, "appearance", held.stored, value, session.user.id, uploadedFontsStillThere(chosenUploads)) : settingsUnchangedStatement(db, "appearance", held.stored),
      ...(readingChanged ? [replaceSettingsStatement(db, "reading", heldReading.stored, nextReading, session.user.id)] : []),
      ...(switched ? [keepThemeChoicesStatement(db, held.value, reading.sections, session.user.id)] : []),
      ...menus.map(({ location, stored, items }) => replaceMenuStatement(db, location, stored, JSON.stringify(items), session.user.id)),
      ...change.statements,
      ...(appearanceChanged ? [auditFor(context, { action: "appearance_saved", target: "appearance", outcome: "done" })] : []),
      ...(sentSections === undefined ? [] : [auditFor(context, { action: "layouts_saved", target: "reading", outcome: "done" })]),
      ...menus.map(({ location }) => auditFor(context, { action: "menu_saved", target: location, outcome: "done" })),
    ]);
  } catch (error) {
    await refuseRemovedFont(db, error, value, chosenUploads);
    throw error;
  }
  const immediate = await visible(context.env.DB, change.jobId);
  if (immediate) context.ctx.waitUntil(sendJob(context.env, change.jobId));
  const live = immediate || await sendJobAndWait(context.env, change.jobId);
  if (live && !immediate) context.ctx.waitUntil(warmHome(context.env, context.ctx));
  return json({ ...saved, ...await menuFeedback(), live, job: change.jobId });
}

/** Section layouts, for owners and editors: changes only the layout fields of existing sections. */
async function saveLayouts(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "menus_theme");
  const body = asBody(await readJson(context.request, SETTINGS_BODY_BYTES));
  const held = await holdSettings(context.env.DB, "reading");
  const current = held.value;
  const { theme } = await readSettings(context.env.DB, "appearance");
  const sections = fitSectionLayouts(withLayouts(body.sections, current.sections, current.sections), theme, await manifestForKey(context.env.DB, theme));
  const change = await settingsChange(context.env.DB, "reading", { ...current, sections }, session.user.id);
  await context.env.DB.batch([
    replaceSettingsStatement(context.env.DB, "reading", held.stored, { ...current, sections }, session.user.id),
    ...change.statements,
    auditFor(context, { action: "layouts_saved", target: "reading", outcome: "done" }),
  ]);
  const immediate = await visible(context.env.DB, change.jobId);
  if (immediate) context.ctx.waitUntil(sendJob(context.env, change.jobId));
  const live = immediate || await sendJobAndWait(context.env, change.jobId);
  return json({ sections, live, job: change.jobId });
}

interface MenuItem {
  label: string;
  url: string;
  children: MenuItem[];
}

function menuItems(value: unknown, depth: number): MenuItem[] {
  if (!Array.isArray(value)) throw badRequest("items must be a list.", { field: "items" });
  return value.map((raw) => {
    const item = asBody(raw);
    const url = text(item, "url", { max: MENU_LIMITS.urlChars, min: 1 });
    if (!safeUrl(url)) throw badRequest(`${url} is not an address a menu can link to.`, { field: "items" });
    // Menus nest one level: a top item may hold a list of links.
    return { label: text(item, "label", { max: MENU_LIMITS.labelChars, min: 1 }), url, children: depth === 0 && item.children !== undefined ? menuItems(item.children, 1) : [] };
  });
}

function boundedMenu(value: unknown): MenuItem[] {
  const items = menuItems(value, 0);
  if (items.reduce((count, item) => count + 1 + item.children.length, 0) > MENU_LIMITS.links) throw badRequest(`Menus hold at most ${MENU_LIMITS.links} links.`);
  return items;
}

/** Keeps the person's unsaved Appearance changes for their own theme preview, checked as a save checks them. */
const DRAFT_ID = /^[0-9a-f]{32}$/;

/** The draft a preview address names is the admin tab's own, made up there, so it is only checked for its form. */
function draftId(params: Record<string, string>): string {
  if (!DRAFT_ID.test(params.draft ?? "")) throw badRequest("Unknown draft.");
  return params.draft!;
}

async function keepPreviewDraft(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "menus_theme");
  const id = draftId(params);
  const body = asBody(await readJson(context.request, SETTINGS_BODY_BYTES));
  if (!Array.isArray(body.sections)) throw badRequest("sections is required.", { field: "sections" });
  const { DB } = context.env;
  const value = await appearance(asBody(body.appearance), await uploadedFontFamilies(DB), DB);
  const menus = asBody(body.menus);
  const sections = fitSectionLayouts(body.sections.map(section), value.theme, await manifestForKey(DB, value.theme));
  const revision = await keepAppearanceDraft(DB, session.user.id, id, {
    appearance: value,
    sections: sections.map(({ path, layout, layoutOptions, perPage, showCovers, showExcerpts, showDates }) => ({ path, layout, layoutOptions, perPage, showCovers, showExcerpts, showDates })),
    menus: { header: boundedMenu(menus.header), footer: boundedMenu(menus.footer) },
  });
  // Only a head start for the save, so a preview never waits for it or fails with it.
  context.ctx.waitUntil(publisherStub(context.env).prepare(session.user.id, { id, revision }, body.chosen === true).catch((error) => logFailure("look_prepare_failed", error)));
  return json({ revision });
}

async function dropPreviewDraft(context: ApiContext, params: Record<string, string>): Promise<Response> {
  await dropAppearanceDraft(context.env.DB, requireCapability(context, "menus_theme").user.id, draftId(params));
  return new Response(null, { status: 204 });
}

async function saveMenu(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "menus_theme");
  const location = params.location;
  if (location !== "header" && location !== "footer") throw badRequest("Unknown menu.");
  const { stored, items } = await menuToSave(context.env.DB, location, await readJson(context.request, SETTINGS_BODY_BYTES));
  const change = await menusChange(context.env.DB, location, items, session.user.id);
  await context.env.DB.batch([
    replaceMenuStatement(context.env.DB, location, stored, JSON.stringify(items), session.user.id),
    ...change.statements,
    auditFor(context, { action: "menu_saved", target: location, outcome: "done" }),
  ]);
  const immediate = await visible(context.env.DB, change.jobId);
  if (immediate) context.ctx.waitUntil(sendJob(context.env, change.jobId));
  const live = immediate || await sendJobAndWait(context.env, change.jobId);
  return json({ items, live, job: change.jobId });
}

export function settingsRoutes(router: Router<ApiContext>): void {
  router.get("/settings", readAll);
  router.post("/settings/use-domain", async (context) => {
    const session = requireCapability(context, "settings");
    const { previous } = asBody(await readJson(context.request, 1024));
    if (typeof previous !== "string" || !(await adoptAddress(context.env, previous))) throw conflict("The site address changed or is unavailable. Reload Settings.");
    await auditFor(context, { action: "settings_saved", target: "site_origin", userId: session.user.id, outcome: "done" }).run();
    return json({ origin: context.env.SITE_ORIGIN });
  });
  router.put("/settings/:group", saveGroup);
  router.get("/appearance", readAppearance);
  router.put("/appearance", saveAppearance);
  router.put("/appearance/layouts", saveLayouts);
router.get("/appearance/preview-pages", previewPages);
  router.put("/appearance/preview/:draft", keepPreviewDraft);
  router.delete("/appearance/preview/:draft", dropPreviewDraft);
  router.put("/menus/:location", saveMenu);
  installDetailsRoutes(router);
  redirectRoutes(router);
}
