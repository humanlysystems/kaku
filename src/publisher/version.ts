// The R2 layout of a site version. Objects are named by their content and never change; a site
// version's list maps every public path to an object and holds the redirects; the live pointer says
// which list visitors get.
//
// A list is stored as a small index and route files. Each route file holds at most
// PUBLISH.routeFilePaths paths and redirects, sorted, and is itself a content-named object under
// OBJECT_PREFIX, so an unchanged route file is shared by the site versions that list it and the
// Publisher's mark and sweep handles it like any page. The index names the first path of each route
// file, so a request reads only the one its path falls in. Lists written before route files hold
// every path in the one object; readers accept both.

import type { PageWindow } from "../render/site";
import type { ContentIndex, Design } from "./snapshot";
import { hash32 } from "../lib/hash32";

export const OBJECT_PREFIX = "site/objects/";
export const versionListKey = (versionId: string) => `site/versions/${versionId}.json`;
export const buildInputKey = (versionId: string) => `site/inputs/${versionId}.json`;

export interface ListedObject {
  page?: PageWindow;
  searchCovers?: import('../search/tools').SearchIndex['c'];
  key: string;
  type: string;
  /** Theme files are content-named in their path too, so browsers may keep them for good. */
  immutable?: boolean;
  /** The page carries a comment or contact form, so it is served with the CSP that allows Turnstile. */
  forms?: boolean;
  /** The page carries the Cloudflare Web Analytics beacon, so it is served with the CSP that allows it. */
  analytics?: boolean;
  /** The page may load Google Analytics, so it is served with the CSP that allows it. */
  googleAnalytics?: boolean;
}

export type ListedRedirect = { to: string; code: 301 | 302 };

/** A site version's whole list, every route file loaded. */
export interface VersionList {
  id: string;
  paths: Record<string, ListedObject>;
  redirects: Record<string, ListedRedirect>;
  notFound: ListedObject;
  /** The object keys of the route files this list was read from; absent for a single-object list. */
  routeFiles?: string[];
  content?: ContentIndex;
  design?: Design;
}

/** One route file: a sorted run of paths and redirects. */
export interface RouteFile {
  paths: Record<string, ListedObject>;
  redirects: Record<string, ListedRedirect>;
}

/** What `site/versions/<id>.json` holds for a list written with route files. */
export interface VersionIndex {
  content?: ContentIndex;
  design?: Design;
  id: string;
  /** In path order; the first route file also takes any path that sorts before its first path. */
  routes: { first: string; key: string }[];
  notFound: ListedObject;
}

export type StoredVersionList = VersionIndex | VersionList;

export const isVersionIndex = (stored: StoredVersionList): stored is VersionIndex => Array.isArray((stored as VersionIndex).routes);

/**
 * The fewest paths a route file holds before a content boundary may close it. Boundaries come from
 * a hash of the path rather than a running count, so adding a page moves only the route file it
 * lands in, and the route files around it keep their content and their object names.
 */
const ROUTE_FILE_MIN_PATHS = 500;
const ROUTE_BOUNDARY_MODULUS = 512;

/** Plain code-unit order, the same in every runtime, so the writer and every reader agree. */
export const comparePaths = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/** Splits a list's paths and redirects into route files of at most `maxPaths` paths each, in path order. */
export function splitRoutes(paths: Record<string, ListedObject>, redirects: Record<string, ListedRedirect>, maxPaths: number): { first: string; file: RouteFile }[] {
  const all = [...new Set([...Object.keys(paths), ...Object.keys(redirects)])].sort(comparePaths);
  const files: { first: string; file: RouteFile }[] = [];
  let current: { first: string; file: RouteFile; size: number } | null = null;
  for (const path of all) {
    const boundary = current !== null && (current.size >= maxPaths || (current.size >= Math.min(ROUTE_FILE_MIN_PATHS, maxPaths) && hash32(path) % ROUTE_BOUNDARY_MODULUS === 0));
    if (current === null || boundary) {
      if (current) files.push({ first: current.first, file: current.file });
      current = { first: path, file: { paths: {}, redirects: {} }, size: 0 };
    }
    if (paths[path]) current.file.paths[path] = paths[path];
    if (redirects[path]) current.file.redirects[path] = redirects[path];
    current.size++;
  }
  if (current) files.push({ first: current.first, file: current.file });
  // An empty site still gets one route file, so every index names at least one.
  return files.length > 0 ? files : [{ first: "", file: { paths: {}, redirects: {} } }];
}

/** The index of the route file a path falls in: the last whose first path is not after it. */
export function routeFor(index: VersionIndex, path: string): number {
  let low = 0;
  let high = index.routes.length - 1;
  let found = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (comparePaths(index.routes[middle]!.first, path) <= 0) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}
