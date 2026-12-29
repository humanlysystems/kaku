// What Make live does to the settings, for its question in Settings › Site versions (everyday mockup, 3): a sentence for
// each setting with a short value, and a name for each one that is too long to say. The settings it leaves alone are in
// restoredSettings (state.ts) and never get here. The tables name every key of a group, so a setting added to a group
// does not compile until it is named.

import { DEFAULT_SETTINGS, homeShowsOf, type HomeShows, type SettingsGroups } from "../db/settings";
import type { BuildInput } from "../render/input";
import { projectPositions } from "./state";

export interface SettingsChanges {
  /** Whole sentences, such as "Site title: “Paper Boats” becomes “My site”." */
  lines: string[];
  /** Names that go into one sentence: "the site icon", "the sections". */
  others: string[];
}

/** The titles and names the sentences need, by entry id and theme key. */
export interface SettingNames {
  entry: (id: string) => string | undefined;
  theme: (key: string) => string;
}

type Value = string | number | boolean | null | undefined;
type Say = { say: string; as?: (value: Value) => string };
type Table<G extends keyof SettingsGroups> = Record<keyof SettingsGroups[G], Say | { name: string } | null>;

/** Longer values are named, not quoted. */
const LONGEST_QUOTE = 60;

const choice = (names: Record<string, string>) => (value: Value) => names[String(value)] ?? String(value);
const plain = (value: Value): string => String(value);
const quoted = (value: Value): string => (value ? `“${value}”` : "empty");
const onOff = (value: Value): string => (value ? "on" : "off");

const GENERAL: Table<"general"> = {
  title: { say: "Site title", as: quoted },
  tagline: { say: "Tagline", as: quoted },
  language: { name: "the site language" },
  timeZone: { say: "Time zone", as: plain },
  dateFormat: { name: "the date format" },
  iconMediaId: { name: "the site icon" },
  contactEmail: { name: "the contact address" },
  social: { name: "the social links" },
  ownerName: { say: "Owner name", as: quoted },
  intro: { name: "the intro" },
};
const READING: Table<"reading"> = {
  postsPerPage: { say: "Posts on each page", as: plain },
  readingTime: { say: "Reading time", as: onOff },
  feedContent: { say: "Each post in a feed", as: choice({ full: "full text", excerpt: "excerpt" }) },
  feedItems: { say: "Items in each feed", as: plain },
  sections: { name: "the sections and their layouts" },
  // Told by homeLine, which needs both.
  home: null,
  homeShows: null,
  comments: { name: "the comment settings" },
  sharing: { name: "the share buttons" },
  search: { name: "the site search settings" },
};
const SEO: Table<"seo"> = {
  searchTitle: { say: "Title in search results", as: quoted },
  defaultDescription: { name: "the default description" },
  shareImageMediaId: { name: "the share image" },
  answerEngines: { say: "AI answer engines may read the site", as: onOff },
  trainingCrawlers: { say: "AI companies may train on the site", as: onOff },
  llmsTxt: { say: "llms.txt and llms-full.txt", as: onOff },
  llmsSummary: { name: "the summary in llms.txt" },
  noindex: { say: "Hide the whole site from search", as: onOff },
  googleVerification: { name: "the Google verification code" },
  bingVerification: { name: "the Bing verification code" },
};
const APPEARANCE: Table<"appearance"> = {
  // Told by themeLine, with what belongs to the theme.
  theme: null,
  mode: null,
  accent: null,
  headingFont: null,
  bodyFont: null,
  textSize: null,
  roundedImages: null,
  textAlign: null,
  photos: null,
  styles: null,
  themeOptions: null,
  menuPlacement: { say: "Header menu", as: choice({ top: "top", left: "left", right: "right", off: "off" }) },
  footerText: { say: "Footer text", as: quoted },
  showCredit: { say: "“Built with Kaku”", as: onOff },
  showSocial: { say: "Social links in the footer", as: onOff },
};
const THEME_STYLE = ["mode", "accent", "headingFont", "bodyFont", "textSize", "roundedImages", "textAlign", "photos", "styles", "themeOptions"] as const;

/** JSON with sorted keys, so the order in which a value was stored is no difference. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, part: unknown) => (part && typeof part === "object" && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part)) ?? "";
const differs = (one: unknown, other: unknown): boolean => canonical(one) !== canonical(other);

function groupChanges<G extends keyof SettingsGroups>(table: Table<G>, now: SettingsGroups[G], then: SettingsGroups[G], out: SettingsChanges): void {
  for (const key of Object.keys(table) as (keyof SettingsGroups[G])[]) {
    const entry = table[key];
    if (!entry || !differs(now[key], then[key])) continue;
    if ("name" in entry) {
      out.others.push(entry.name);
      continue;
    }
    const [from, to] = [now[key], then[key]].map((value) => (entry.as ?? plain)(value as Value));
    if (from!.length > LONGEST_QUOTE || to!.length > LONGEST_QUOTE) out.others.push(`the ${entry.say.toLowerCase()}`);
    else out.lines.push(`${entry.say}: ${from} becomes ${to}.`);
  }
}

function homeText(shows: HomeShows, sections: SettingsGroups["reading"]["sections"], names: SettingNames, isOnlyLatest: boolean): string {
  if (shows.kind === "mix") return "your own mix of blocks";
  if (shows.kind === "page") return `the page “${names.entry(shows.entryId) || "Untitled"}”`;
  const section = sections.find(({ path }) => path === shows.section)?.name ?? shows.section;
  return isOnlyLatest ? "your latest posts" : `the latest from ${section}`;
}

function homeLine(now: SettingsGroups["reading"], then: SettingsGroups["reading"], names: SettingNames, out: SettingsChanges): void {
  const [from, to] = [homeShowsOf(now), homeShowsOf(then)];
  const oneIsLatest = (from.kind === "latest") !== (to.kind === "latest");
  if (differs(from, to)) out.lines.push(`Home page: ${homeText(from, now.sections, names, oneIsLatest)} becomes ${homeText(to, then.sections, names, oneIsLatest)}.`);
  else if (to.kind === "mix" && differs(now.home, then.home)) out.others.push("the blocks on the home page");
}

function themeLine(now: SettingsGroups["appearance"], then: SettingsGroups["appearance"], names: SettingNames, out: SettingsChanges): void {
  if (now.theme !== then.theme) out.lines.push(`Theme: ${names.theme(now.theme)} becomes ${names.theme(then.theme)}, with the colours and fonts it had.`);
  else if (THEME_STYLE.some((key) => differs(now[key], then[key]))) out.others.push(`the colours, fonts and options of ${names.theme(then.theme)}`);
}

/** The projects both show, in the order each has them. */
function projectOrder(input: BuildInput, other: BuildInput): string[] {
  const shared = new Set(other.entries.filter(({ type }) => type === "project").map(({ entryId }) => entryId));
  return Object.entries(projectPositions(input.entries))
    .filter(([id]) => shared.has(id))
    .sort(([, a], [, b]) => a - b)
    .map(([id]) => id);
}

/** What goes back when `target` is made live over `live`. A setting an old version does not have counts as its default. */
export function settingsChanges(live: BuildInput, target: BuildInput, names: SettingNames): SettingsChanges {
  const out: SettingsChanges = { lines: [], others: [] };
  const of = <G extends "general" | "reading" | "seo" | "appearance">(input: BuildInput, group: G) => ({ ...DEFAULT_SETTINGS[group], ...input.settings[group] }) as SettingsGroups[G];
  const [appearanceNow, appearanceThen] = [of(live, "appearance"), of(target, "appearance")];
  const [readingNow, readingThen] = [of(live, "reading"), of(target, "reading")];
  groupChanges(GENERAL, of(live, "general"), of(target, "general"), out);
  themeLine(appearanceNow, appearanceThen, names, out);
  homeLine(readingNow, readingThen, names, out);
  groupChanges(APPEARANCE, appearanceNow, appearanceThen, out);
  groupChanges(READING, readingNow, readingThen, out);
  groupChanges(SEO, of(live, "seo"), of(target, "seo"), out);
  // Site versions built before these were published leave them as they are.
  const [emailNow, emailThen] = [live.settings.email, target.settings.email];
  if (emailNow && emailThen && emailNow.contactForm !== emailThen.contactForm) out.lines.push(`Contact form: ${onOff(emailNow.contactForm)} becomes ${onOff(emailThen.contactForm)}.`);
  const [servicesNow, servicesThen] = [live.settings.integrations, target.settings.integrations];
  if (servicesNow && servicesThen) {
    if (!!servicesNow.newsletter !== !!servicesThen.newsletter) out.lines.push(`Newsletter form: ${onOff(servicesNow.newsletter)} becomes ${onOff(servicesThen.newsletter)}.`);
    if (differs(servicesNow.support, servicesThen.support)) out.others.push("the support button");
  }
  if (differs(projectOrder(live, target), projectOrder(target, live))) out.others.push("the order of your projects");
  return out;
}

/** The page a version has as its home page, if it is one. */
export function homePageId({ settings }: BuildInput): string | null {
  const shows = homeShowsOf(settings.reading);
  return shows.kind === "page" ? shows.entryId : null;
}
