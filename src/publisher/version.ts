// The R2 layout of a site version. Objects are named by their content and never change; a site
// version's list maps every public path to an object and holds the redirects; the live pointer says
// which list visitors get.

export const OBJECT_PREFIX = "site/objects/";
export const versionListKey = (versionId: string) => `site/versions/${versionId}.json`;
export const buildInputKey = (versionId: string) => `site/inputs/${versionId}.json`;

export interface ListedObject {
  key: string;
  type: string;
  /** Theme files are content-named in their path too, so browsers may keep them for good. */
  immutable?: boolean;
  /** The page carries a comment or contact form, so it is served with the CSP that allows Turnstile. */
  forms?: boolean;
}

/**
 * Deferred: the design splits a large site's list into route files of at most 2,000 paths. Kaku
 * writes one list per site version; a personal site stays well inside one Worker's memory with it.
 */
export interface VersionList {
  id: string;
  paths: Record<string, ListedObject>;
  redirects: Record<string, { to: string; code: 301 | 302 }>;
  notFound: ListedObject;
}
