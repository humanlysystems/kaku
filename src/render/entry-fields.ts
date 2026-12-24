// An entry's free-form fields, read the same way wherever a published copy is used.

import { safeUrl } from "../lib/html";
import type { PublishedEntry } from "./types";

export function parseFields(json: string): Record<string, unknown> {
  try {
    const value = JSON.parse(json) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * A project gets its own page only when "Give it its own page" is on, matching the admin and the
 * themes, which treat a missing switch as off and never link to such a page.
 */
export const hasOwnPage = (entry: Pick<PublishedEntry, "type" | "fields">): boolean => entry.type !== "project" || entry.fields.ownPage === true;

/**
 * Where a link to the entry goes. A project without its own page has no address to link to, so as on
 * the projects list it links to its first card link, or else to its section.
 */
export function entryLink(entry: Pick<PublishedEntry, "type" | "fields" | "path" | "section">): string {
  if (hasOwnPage(entry)) return entry.path;
  const links = Array.isArray(entry.fields.links) ? (entry.fields.links as unknown[]) : [];
  for (const link of links) {
    const { label, url } = (link ?? {}) as { label?: unknown; url?: unknown };
    const safe = typeof url === "string" && typeof label === "string" && label.trim() ? safeUrl(url.trim()) : null;
    if (safe) return safe;
  }
  return entry.section ?? "/";
}
