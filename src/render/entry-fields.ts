// An entry's free-form fields, read the same way wherever a published copy is used.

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
