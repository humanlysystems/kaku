// What became of the pages the header and footer menus link to. Kaku never changes a menu by itself: Appearance › Menus
// names each link that no longer opens its page and offers the repair, and moving a linked page to the trash or
// unpublishing it says so. Links to other sites are left alone.

import { GENERATED_PATHS } from "../config";
import { isUnderPath, normalizePath } from "../lib/paths";
import { livePointer } from "../publisher/pointer";
import { servedPaths } from "../publisher/serve";
import { type EntryRow, frozenCopies, LIVE_PATH_SQL } from "./entries";
import { entryTitle, TITLE_COLUMNS_SQL } from "./note";

/**
 * `moved`: visitors are sent on to `to`. The others open the "not found" page: in the trash, a draft, a draft that was
 * on the site before, scheduled, an address that waits for its page to be published, or nothing known there.
 */
export type MenuLinkState = "moved" | "trash" | "draft" | "draft_again" | "scheduled" | "waiting" | "gone";

export interface MenuLinkProblem {
  url: string;
  state: MenuLinkState;
  title: string | null;
  to?: string;
}

interface Candidate {
  path: string;
  source: "address" | "owner" | "redirect";
  type: string;
  title: string | null;
  body_json: string | null;
  status: string;
  deleted_at: string | null;
  live_path: string | null;
  was_published: number;
}

/** Answered by Kaku itself, not from the site version. */
const OWN_PREFIXES = ["/media", "/_kaku", "/.well-known", ...GENERATED_PATHS];

/** The path a menu address has on this site; null for another site, a mail address, or a bare #part. */
export function pathOnSite(url: string, origin: string): string | null {
  if (!/^(\/|https?:)/i.test(url)) return null;
  try {
    const address = new URL(url, origin);
    return address.origin === new URL(origin).origin ? normalizePath(address.pathname) : null;
  } catch {
    return null;
  }
}

/**
 * The entries that have, had or are about to have an address: by their working address, by the hold a kept copy has
 * on it, and by the redirect a published change of address left.
 */
const CANDIDATES_SQL = `WITH asked (path) AS (SELECT value FROM json_each(?)),
  found (path, source, entry_id) AS (
    SELECT public_path, 'address', id FROM entries WHERE public_path IN (SELECT path FROM asked)
    UNION ALL SELECT o.path, 'owner', o.owner_id FROM asked JOIN path_owners o ON o.path = asked.path AND o.owner_kind = 'entry'
    UNION ALL SELECT asked.path, 'redirect', json_extract(s.value_json, '$') FROM asked JOIN published_state s ON s.key = 'redirect:' || asked.path
  )
  SELECT found.path, found.source, ${TITLE_COLUMNS_SQL}, e.status, e.deleted_at,
    CASE WHEN e.published_publication_id IS NOT NULL AND e.deleted_at IS NULL THEN ${LIVE_PATH_SQL} END AS live_path,
    EXISTS (SELECT 1 FROM entry_publications p WHERE p.entry_id = e.id) AS was_published
  FROM found JOIN entries e ON e.id = found.entry_id
  ORDER BY e.deleted_at IS NOT NULL, e.deleted_at DESC`;

function offSiteState(entry: Candidate): MenuLinkState {
  if (entry.deleted_at) return "trash";
  if (entry.live_path) return "waiting";
  if (entry.status === "scheduled") return "scheduled";
  return entry.was_published ? "draft_again" : "draft";
}

/** The menu links that do not open their page, in no particular order. `sectionPaths` always answer. */
export async function menuLinkProblems(env: Env, urls: readonly string[], origin: string, adminPath: string, sectionPaths: readonly string[]): Promise<MenuLinkProblem[]> {
  const pathOf = new Map([...new Set(urls)].map((url) => [url, pathOnSite(url, origin)]));
  const always = new Set(["/", ...sectionPaths]);
  const paths = [...new Set(pathOf.values())].filter((path): path is string => path !== null && !always.has(path) && ![adminPath, ...OWN_PREFIXES].some((prefix) => isUnderPath(path, prefix)));
  if (!paths.length) return [];
  const asked = JSON.stringify(paths);
  const [found, redirected] = await Promise.all([
    env.DB.prepare(CANDIDATES_SQL).bind(asked).all<Candidate>(),
    env.DB.prepare("SELECT from_path FROM redirects WHERE from_path IN (SELECT value FROM json_each(?))").bind(asked).all<{ from_path: string }>(),
  ]);
  // A redirect the owner made is on purpose, whatever used to be at the address.
  const redirects = new Set(redirected.results.map((row) => row.from_path));
  const problems = new Map<string, Omit<MenuLinkProblem, "url">>();
  const unknown: string[] = [];
  for (const path of paths) {
    const candidates = found.results.filter((row) => row.path === path);
    if (redirects.has(path) || candidates.some((row) => row.live_path === path)) continue;
    const moved = candidates.find((row) => row.source === "redirect" && row.live_path);
    // A kept copy of a page that is live elsewhere says nothing about this address.
    const off = candidates.find((row) => row.source !== "owner" || !row.live_path);
    if (moved) problems.set(path, { state: "moved", title: entryTitle(moved), to: moved.live_path! });
    else if (off) problems.set(path, { state: offSiteState(off), title: entryTitle(off) });
    else unknown.push(path);
  }
  const { versionId } = unknown.length ? await livePointer(env) : { versionId: null };
  if (versionId) {
    const served = await servedPaths(env, versionId, unknown);
    for (const path of unknown) if (!served.has(path)) problems.set(path, { state: "gone", title: null });
  }
  return [...pathOf].flatMap(([url, path]) => (path !== null && problems.has(path) ? [{ url, ...problems.get(path)! }] : []));
}

interface StoredItem {
  url: string;
  children?: StoredItem[];
}

export const menuUrls = (items: readonly StoredItem[]): string[] => items.flatMap((item) => [item.url, ...menuUrls(item.children ?? [])]);

/** The menus that still link to the page an entry had, given the entry as it was before it left the site. */
export async function menusLinkingTo(db: D1Database, entry: EntryRow, origin: string): Promise<string[]> {
  const path = (await frozenCopies(db, entry)).liveCopy?.path;
  if (!path) return [];
  const { results } = await db.prepare("SELECT location, items_json FROM menus ORDER BY location DESC").all<{ location: string; items_json: string }>();
  return results.filter((row) => menuUrls(JSON.parse(row.items_json) as StoredItem[]).some((url) => pathOnSite(url, origin) === path)).map((row) => row.location);
}
