// Every public path goes through normalizePath before it is stored, compared or looked up, so two
// spellings of one address can never belong to two owners.

import { GENERATED_PATHS, RESERVED_PATH_PREFIXES } from "../config";

export class PathError extends Error {}

/**
 * Lowercases, decodes percent-escapes once, applies Unicode NFC, collapses repeated slashes and drops
 * the trailing slash. Refuses dot segments, control characters and backslashes rather than
 * resolving them, because a path that needs resolving is never one a person typed on purpose.
 */
export function normalizePath(raw: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new PathError("The address has a broken percent-escape.");
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(decoded)) throw new PathError("The address has characters that are not allowed.");
  let path = decoded.normalize("NFC").toLowerCase().replace(/\/{2,}/g, "/");
  if (!path.startsWith("/")) path = `/${path}`;
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  // A % left after the one decode would decode into something else later, so the same address
  // could pass a check now and mean a reserved path after a second normalization.
  if (path.includes("%")) throw new PathError("The address cannot contain %.");
  if (path.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new PathError("The address cannot contain . or .. parts.");
  }
  return path;
}

/** Builds a slug from a title: lowercase letters, digits and single hyphens. */
export function slugify(title: string, maxLength: number): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/, "");
  return slug || "untitled";
}

/**
 * The address a new entry has until someone gives it one. Compare with this, never with how it starts: "draft-notes"
 * is an address a person can pick.
 */
export const placeholderSlug = (entryId: string): string => `draft-${entryId.slice(0, 8)}`;

/** The longest a tag's slug gets, where it is stored and where its page is named. */
export const TAG_SLUG_CHARS = 60;

/** A tag's page. */
export const tagPath = (slug: string): string => `/tag/${slug}`;

export const isValidSlug = (slug: string): boolean => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);

/** True for the admin, media, Kaku's own assets, well-known files and generated files. */
export function isReservedPath(path: string, adminPath: string): boolean {
  const prefixes = [...RESERVED_PATH_PREFIXES, normalizePath(adminPath)];
  if (prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return true;
  return (GENERATED_PATHS as readonly string[]).includes(path);
}

export const isUnderPath = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`);
