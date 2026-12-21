// Settings (owners), plus Appearance (owners and editors): theme, style, menus and section layouts.
// Each group is rebuilt field by field from the request, so an unknown or mistyped field is refused
// rather than stored.

import type { ApiContext } from "./context";
import { auditFor, requireCapability, requireRecentSignIn } from "./context";
import { RESERVED_PATH_PREFIXES } from "../config";
import { readAllSettings, readSettings, type Section, type SettingsGroups, SOCIAL_NETWORKS, THEME_NAMES, writeSettingsStatement } from "../db/settings";
import { badRequest, json, readJson } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, type Body, bool, int, oneOf, text } from "../http/validate";
import { safeUrl } from "../lib/html";
import { isReservedPath, isValidSlug, normalizePath, PathError } from "../lib/paths";
import { nowIso } from "../lib/time";

const SETTINGS_BODY_BYTES = 64_000;
const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;
const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const FONTS = ["Charter", "IBM Plex Sans", "IBM Plex Serif", "IBM Plex Mono", "System"] as const;
const MAX_SECTIONS = 12;
const MAX_MENU_ITEMS = 40;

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

const urlField = (body: Body, field: string, optional = true): string => {
  const value = text(body, field, { max: 500, optional });
  if (value && (!safeUrl(value) || !/^https:\/\//.test(value))) throw badRequest(`${field} must be an https:// address.`, { field });
  return value;
};

function general(body: Body): SettingsGroups["general"] {
  const social = asBody(body.social ?? {});
  const links: SettingsGroups["general"]["social"] = {};
  for (const network of Object.keys(social)) {
    if (!(SOCIAL_NETWORKS as readonly string[]).includes(network)) throw badRequest(`Unknown social network ${network}.`, { field: "social" });
    const value = urlField(social, network);
    if (value) links[network as keyof typeof links] = value;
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
  const layout = text(body, "layout", { max: 40 });
  if (!isValidSlug(layout)) throw badRequest("Unknown layout.", { field: "layout" });
  return {
    path: pathField(body, "path"),
    name: text(body, "name", { max: 60, min: 1 }),
    type: oneOf(body, "type", ["post", "project"] as const),
    // Deferred: layouts are checked against the active theme's theme.json once themes are built.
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
  const kind = oneOf(body, "kind", ["intro", "latest", "projects", "page"] as const);
  if (kind === "intro") return { kind };
  if (kind === "page") return { kind, entryId: text(body, "entryId", { max: 64 }) };
  if (kind === "projects") return { kind, section: pathField(body, "section") };
  return { kind, section: pathField(body, "section"), count: int(body, "count", { min: 1, max: 20 }) ?? 5 };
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
  if (!Array.isArray(body.home) || body.home.length > 12) throw badRequest("home must be a list of at most 12 blocks.", { field: "home" });
  const comments = asBody(body.comments ?? {});
  return {
    postsPerPage: int(body, "postsPerPage", { min: 1, max: 100 }) ?? 10,
    readingTime: bool(body, "readingTime", true),
    feedContent: oneOf(body, "feedContent", ["full", "excerpt"] as const),
    sections,
    home: body.home.map(homeBlock),
    comments: {
      enabled: bool(comments, "enabled", true),
      closeAfterDays: numberOf(comments, "closeAfterDays", [0, 30, 90, 365] as const, 0),
      holdFirst: oneOf(comments, "holdFirst", ["always", "none"] as const),
      nestDepth: numberOf(comments, "nestDepth", [0, 2, 3, 4, 5] as const, 5),
      notifyOwners: bool(comments, "notifyOwners", true),
    },
  };
}

function numberOf<T extends number>(body: Body, field: string, allowed: readonly T[], fallback: T): T {
  const value = body[field] ?? fallback;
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
    answerEngines: bool(body, "answerEngines"),
    trainingCrawlers: bool(body, "trainingCrawlers"),
    llmsSummary: text(body, "llmsSummary", { max: 2000, optional: true }),
    markdownCopies: bool(body, "markdownCopies"),
    noindex: bool(body, "noindex"),
    googleVerification: verification("googleVerification"),
    bingVerification: verification("bingVerification"),
  };
}

function appearance(body: Body): SettingsGroups["appearance"] {
  const accent = text(body, "accent", { max: 7 });
  if (!HEX_COLOUR.test(accent)) throw badRequest("accent must be a colour such as #C2410C.", { field: "accent" });
  return {
    theme: oneOf(body, "theme", THEME_NAMES),
    mode: oneOf(body, "mode", ["light", "dark", "auto"] as const),
    accent,
    headingFont: oneOf(body, "headingFont", FONTS),
    bodyFont: oneOf(body, "bodyFont", FONTS),
    textSize: oneOf(body, "textSize", ["small", "medium", "large"] as const),
    roundedImages: bool(body, "roundedImages"),
    menuPlacement: oneOf(body, "menuPlacement", ["top", "left", "right", "off"] as const),
    footerText: text(body, "footerText", { max: 300, optional: true }),
    showCredit: bool(body, "showCredit"),
    showSocial: bool(body, "showSocial"),
  };
}

function security(body: Body): SettingsGroups["security"] {
  const adminPath = pathField(body, "adminPath");
  if (adminPath.split("/").length !== 2 || !isValidSlug(adminPath.slice(1)) || adminPath.length < 4) throw badRequest("The admin address is one word of at least 3 letters, such as /ctrl.", { field: "adminPath" });
  if (RESERVED_PATH_PREFIXES.some((prefix) => prefix !== "/ctrl" && (adminPath === prefix || adminPath.startsWith(`${prefix}/`)))) throw badRequest("That address is reserved.", { field: "adminPath" });
  return { adminPath, ownerEmailCodes: bool(body, "ownerEmailCodes"), newDeviceEmail: bool(body, "newDeviceEmail") };
}

async function readAll(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  return json({ settings: await readAllSettings(context.env.DB) });
}

/** Saves one settings group. Security and the admin address need a recent sign-in. */
async function saveGroup(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "settings");
  const body = asBody(await readJson(context.request, SETTINGS_BODY_BYTES));
  const group = params.group;
  let value: SettingsGroups[keyof SettingsGroups];
  if (group === "general") value = general(body);
  else if (group === "reading") value = reading(body, context.adminPath);
  else if (group === "seo") value = seo(body);
  else if (group === "appearance") value = appearance(body);
  else if (group === "security") {
    requireRecentSignIn(context);
    value = security(body);
    // Deferred: a new admin address reaches visitors' routing when the Publisher writes the next
    // live pointer (publishing milestone). Until then the stored value is shown but /ctrl stays.
  } else throw badRequest("Unknown settings group.");
  await context.env.DB.batch([
    writeSettingsStatement(context.env.DB, group as "general", value as SettingsGroups["general"], session.user.id),
    auditFor(context, { action: "settings_saved", target: group, outcome: "done" }),
  ]);
  return json({ settings: value });
}

async function readAppearance(context: ApiContext): Promise<Response> {
  requireCapability(context, "menus_theme");
  const [appearanceSettings, readingSettings, menus] = await Promise.all([
    readSettings(context.env.DB, "appearance"),
    readSettings(context.env.DB, "reading"),
    context.env.DB.prepare("SELECT location, items_json FROM menus").all<{ location: string; items_json: string }>(),
  ]);
  const menuMap: Record<string, unknown> = { header: [], footer: [] };
  for (const row of menus.results) menuMap[row.location] = JSON.parse(row.items_json);
  return json({ appearance: appearanceSettings, sections: readingSettings.sections, menus: menuMap });
}

/** Theme and style, for owners and editors (Appearance). */
async function saveAppearance(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "menus_theme");
  const value = appearance(asBody(await readJson(context.request, SETTINGS_BODY_BYTES)));
  await context.env.DB.batch([writeSettingsStatement(context.env.DB, "appearance", value, session.user.id), auditFor(context, { action: "appearance_saved", target: "appearance", outcome: "done" })]);
  return json({ appearance: value });
}

/** Section layouts, for owners and editors: changes only the layout fields of existing sections. */
async function saveLayouts(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "menus_theme");
  const body = asBody(await readJson(context.request, SETTINGS_BODY_BYTES));
  if (!Array.isArray(body.sections)) throw badRequest("sections is required.", { field: "sections" });
  const current = await readSettings(context.env.DB, "reading");
  const updates = new Map(body.sections.map((item) => [text(asBody(item), "path", { max: 120 }), section({ ...current.sections.find((s) => s.path === asBody(item).path), ...asBody(item) })]));
  const sections = current.sections.map((item) => {
    const update = updates.get(item.path);
    return update ? { ...item, layout: update.layout, layoutOptions: update.layoutOptions, showCovers: update.showCovers, showExcerpts: update.showExcerpts, showDates: update.showDates, perPage: update.perPage } : item;
  });
  await context.env.DB.batch([
    writeSettingsStatement(context.env.DB, "reading", { ...current, sections }, session.user.id),
    auditFor(context, { action: "layouts_saved", target: "reading", outcome: "done" }),
  ]);
  return json({ sections });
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
    const url = text(item, "url", { max: 500, min: 1 });
    if (!safeUrl(url)) throw badRequest(`${url} is not an address a menu can link to.`, { field: "items" });
    // Menus nest one level: a top item may hold a list of links.
    return { label: text(item, "label", { max: 60, min: 1 }), url, children: depth === 0 && item.children !== undefined ? menuItems(item.children, 1) : [] };
  });
}

async function saveMenu(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "menus_theme");
  const location = params.location;
  if (location !== "header" && location !== "footer") throw badRequest("Unknown menu.");
  const items = menuItems(asBody(await readJson(context.request, SETTINGS_BODY_BYTES)).items, 0);
  if (items.reduce((count, item) => count + 1 + item.children.length, 0) > MAX_MENU_ITEMS) throw badRequest(`Menus hold at most ${MAX_MENU_ITEMS} links.`);
  await context.env.DB.batch([
    context.env.DB.prepare("INSERT INTO menus (location, items_json, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (location) DO UPDATE SET items_json = excluded.items_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by").bind(
      location,
      JSON.stringify(items),
      nowIso(),
      session.user.id,
    ),
    auditFor(context, { action: "menu_saved", target: location, outcome: "done" }),
  ]);
  return json({ items });
}

export function settingsRoutes(router: Router<ApiContext>): void {
  router.get("/settings", readAll);
  router.put("/settings/:group", saveGroup);
  router.get("/appearance", readAppearance);
  router.put("/appearance", saveAppearance);
  router.put("/appearance/layouts", saveLayouts);
  router.put("/menus/:location", saveMenu);
}
