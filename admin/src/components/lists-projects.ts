// Projects are entries of type project. Their card fields (one line, group, status, links, icon and
// whether they have their own page), their details (year, kind, client, role) and their photo gallery
// live in fields_json; their order is menu_order.

import { GALLERY_LAYOUTS, type GalleryImage } from "../../../src/content/body";
import { api } from "../api";
import { h, s } from "../dom";
import type { GalleryState } from "./editor-gallery";

export type ProjectStatus = "active" | "paused" | "archived";

export const PROJECT_STATUSES: { value: ProjectStatus; label: string; pill: string }[] = [
  { value: "active", label: "Active", pill: "pill-published" },
  { value: "paused", label: "Paused", pill: "pill-scheduled" },
  { value: "archived", label: "Archived", pill: "pill-draft" },
];

/** Room for the one line on a card (ProjectEditor mockup, "26 / 80"). */
export const PROJECT_LINE_MAX = 80;
/** The list endpoint's largest page; projects are read whole because they are ordered by hand. */
const PROJECTS_PER_REQUEST = 100;

export interface ProjectLink {
  label: string;
  url: string;
}

export interface ProjectFields {
  line: string;
  group: string;
  status: ProjectStatus;
  links: ProjectLink[];
  iconMediaId: string | null;
  ownPage: boolean;
  year: string;
  kind: string;
  client: string;
  role: string;
  /** The photos at the top of the project's page, or null when it has none. */
  gallery: GalleryState | null;
}

export interface ProjectRow {
  id: string;
  title: string;
  slug: string;
  status: "draft" | "scheduled" | "published";
  menu_order: number;
  version: number;
  fields_json: string;
  icon_url: string | null;
}

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

/** Reads stored fields, tolerating rows saved before a field existed. */
export function projectFields(json: string): ProjectFields {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(json || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch {
    // A row that does not parse shows as an empty project rather than breaking the list.
  }
  const status = PROJECT_STATUSES.find((choice) => choice.value === raw.status)?.value ?? "active";
  const links = Array.isArray(raw.links) ? raw.links.map((link: unknown) => ({ label: asText((link as ProjectLink)?.label), url: asText((link as ProjectLink)?.url) })) : [];
  return { line: asText(raw.line), group: asText(raw.group), status, links, iconMediaId: asText(raw.iconMediaId) || null, ownPage: raw.ownPage === true, year: asText(raw.year), kind: asText(raw.kind), client: asText(raw.client), role: asText(raw.role), gallery: galleryOf(raw.gallery) };
}

function galleryOf(value: unknown): GalleryState | null {
  const gallery = value as { layout?: unknown; images?: unknown } | null;
  if (!gallery || !Array.isArray(gallery.images) || !gallery.images.length) return null;
  const layout = GALLERY_LAYOUTS.find((choice) => choice === gallery.layout) ?? "grid";
  return { layout, images: gallery.images as GalleryImage[] };
}

/** "Furniture, 2026", the line a project card shows under its name (ProjectsPortfolio mockup). */
export const kindYear = (fields: ProjectFields): string => [fields.kind.trim(), fields.year.trim()].filter(Boolean).join(", ");

export const statusOf = (status: ProjectStatus) => PROJECT_STATUSES.find((choice) => choice.value === status) ?? PROJECT_STATUSES[0]!;

export const projectPill = (status: ProjectStatus) => h("span", { class: ["pill", statusOf(status).pill] }, statusOf(status).label);

export const arrowIcon = (up: boolean) => s("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.2, "aria-hidden": "true" }, s("path", { d: up ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6" }));

/** The project's icon, or its first letter on a plain tile when it has none. */
export function projectTile(title: string, iconUrl: string | null, big = false): HTMLElement {
  const tile = h("span", { class: ["lists-tile", big && "lists-tile-big"], "aria-hidden": "true" });
  if (iconUrl) tile.append(h("img", { src: iconUrl, alt: "" }));
  else tile.append((title.trim()[0] ?? "?").toUpperCase());
  return tile;
}

let savingOrder: Promise<unknown> = Promise.resolve();

/**
 * Waits until a new order is stored, or has failed, which its own message says. Storing it gives each project it
 * moves a new version, so a project read before that could not be saved.
 */
export const orderSettled = (): Promise<unknown> => savingOrder.catch(() => undefined);

/** Every project in display order. */
export async function loadAllProjects(): Promise<ProjectRow[]> {
  await orderSettled();
  const rows: ProjectRow[] = [];
  for (let page = 1; ; page++) {
    const data = await api.get<{ entries: ProjectRow[]; total: number }>(`/entries?type=project&perPage=${PROJECTS_PER_REQUEST}&page=${page}`);
    rows.push(...data.entries);
    if (rows.length >= data.total || data.entries.length === 0) return rows;
  }
}

/**
 * Saves each project's position as its menu_order, writing only the rows that moved. Rows start
 * at 0 when new, so the first reorder numbers them all. `skipId` is left to its own form's save.
 * One order is saved after another: two at once would send the same version of a row, and the second is refused.
 */
export function saveOrder(rows: ProjectRow[], skipId?: string): Promise<void> {
  const saved = orderSettled().then(() => savePositions(rows, skipId));
  savingOrder = saved;
  return saved;
}

async function savePositions(rows: ProjectRow[], skipId?: string): Promise<void> {
  for (const [index, row] of rows.entries()) {
    if (row.menu_order === index || row.id === skipId) continue;
    const saved = await api.put<{ version: number }>(`/entries/${row.id}`, { version: row.version, menu_order: index });
    row.version = saved.version;
    row.menu_order = index;
  }
}

/** Moves `id` by `step` places among `visible` (a filtered view of `rows`), keeping hidden rows where they are. */
export function moveAmong(rows: ProjectRow[], visible: ProjectRow[], id: string, step: number): ProjectRow[] | null {
  const from = visible.findIndex((row) => row.id === id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= visible.length) return null;
  const reordered = [...visible];
  const [moved] = reordered.splice(from, 1);
  reordered.splice(to, 0, moved!);
  return placeVisible(rows, visible, reordered);
}

/** Puts the reordered visible rows back into the places the visible rows held in the full list. */
export function placeVisible(rows: ProjectRow[], visible: ProjectRow[], reordered: ProjectRow[]): ProjectRow[] {
  const visibleIds = new Set(visible.map((row) => row.id));
  const queue = [...reordered];
  return rows.map((row) => (visibleIds.has(row.id) ? queue.shift()! : row));
}
