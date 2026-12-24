// Settings › Reading › Redirects (SettingsReadingRedirects mockup): every redirect the site keeps,
// with where it came from. Redirects added by hand or by an import live in the redirects table and
// own their old address in path_owners, like an entry owns its own; the ones an entry's address
// change left behind stay owned by that entry (docs/design.md, "Data model", path_claims). Each add
// or remove is a site operation, so visitors get it with the next site version.

import { type ApiContext, auditFor, requireCapability } from "./context";
import { NOTES_PATH, REDIRECT_LIMITS } from "../config";
import { policyHolds } from "../content/paths";
import { auditRowWritten, type SqlCondition } from "../db/audit";
import { readSettings } from "../db/settings";
import { randomId } from "../lib/crypto";
import { safeUrl } from "../lib/html";
import { isReservedPath, isUnderPath, normalizePath, PathError } from "../lib/paths";
import { nowIso } from "../lib/time";
import { recordOp, sendJob } from "../publisher/ops";
import { badRequest, conflict, json, notFound, readJson } from "../http/respond";
import { asBody, type Body, text } from "../http/validate";
import type { Router } from "../http/router";

export type RedirectSource = "import" | "address_change" | "manual";

/** Public lists under reserved prefixes that a redirect may still point at. */
const LIST_PREFIXES = ["/tag", "/author", NOTES_PATH];

/**
 * Every redirect, in the mockup's order: imports, then address changes, then those added by hand. An
 * address change points at the entry's published address, from the publication the published state
 * names, since that is where visitors land; an unsaved or unpublished change to the address is not.
 * An entry that is not published has no such address, and its redirect shows its last saved one.
 */
const ALL_REDIRECTS = `
  SELECT from_path AS "from", to_url AS "to", source, CASE source WHEN 'import' THEN 0 ELSE 2 END AS rank FROM redirects
  UNION ALL
  SELECT substr(s.key, length('redirect:') + 1), COALESCE(json_extract(p.data_json, '$.path'), e.public_path), 'address_change', 1
    FROM published_state s
    JOIN entries e ON e.id = json_extract(s.value_json, '$') AND e.deleted_at IS NULL
    LEFT JOIN published_state live ON live.key = 'entry:' || e.id
    LEFT JOIN entry_publications p ON p.id = json_extract(live.value_json, '$')
    WHERE s.key LIKE 'redirect:%'`;

const likeEscape = (value: string): string => value.replace(/[\\%_]/g, (character) => `\\${character}`);

async function listRedirects(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const params = context.url.searchParams;
  const query = (params.get("q") ?? "").trim().slice(0, 100);
  const offset = Math.max(0, Math.min(1_000_000, Number.parseInt(params.get("offset") ?? "0", 10) || 0));
  const where = query ? `WHERE "from" LIKE ?1 ESCAPE '\\' OR "to" LIKE ?1 ESCAPE '\\'` : "";
  const bindings = query ? [`%${likeEscape(query)}%`] : [];
  const [rows, total] = await context.env.DB.batch<Record<string, unknown>>([
    context.env.DB.prepare(`SELECT "from", "to", source FROM (${ALL_REDIRECTS}) ${where} ORDER BY rank, "from" LIMIT ${REDIRECT_LIMITS.pageSize} OFFSET ${offset}`).bind(...bindings),
    context.env.DB.prepare(`SELECT COUNT(*) AS n FROM (${ALL_REDIRECTS}) ${where}`).bind(...bindings),
  ]);
  return json({ redirects: rows?.results ?? [], total: Number(total?.results[0]?.n ?? 0), pageSize: REDIRECT_LIMITS.pageSize });
}

/** A path on this site, from a path or a full address on the site's own origin; null when it is elsewhere. */
function sitePath(value: string, origin: string, field: string): string | null {
  let raw = value;
  if (/^https?:\/\//i.test(value)) {
    const url = URL.parse(value);
    if (!url) throw badRequest("That address is not a valid web address.", { field });
    // http:// and www. forms of the site's own host come back to the site, so they count as this site
    // for the loop check; any other host is elsewhere.
    const bareHost = (host: string): string => host.toLowerCase().replace(/^www\./, "");
    if (bareHost(url.hostname) !== bareHost(new URL(origin).hostname)) return null;
    raw = url.pathname + url.search + url.hash;
  }
  // The site answers by path alone, so a ? or # part could never match.
  if (/[?#]/.test(raw) || !raw.startsWith("/")) throw badRequest(field === "from" ? "Enter the old address as a path on this site, such as /old-page." : "Enter a path on this site, such as /about, or a full address.", { field });
  try {
    return normalizePath(raw);
  } catch (error) {
    if (error instanceof PathError) throw badRequest(error.message, { field });
    throw error;
  }
}

/** Why `from` cannot become a redirect: the same ownership rules an entry's address goes through (src/content/paths.ts). */
async function oldAddressTaken(db: D1Database, from: string, adminPath: string): Promise<string | null> {
  if (from === "/" || isReservedPath(from, adminPath)) return "That address is reserved for the site itself.";
  if (await policyHolds(db, from)) return "The privacy policy uses that address.";
  const sections = (await readSettings(db, "reading")).sections;
  if (sections.some((section) => isUnderPath(from, section.path))) return "A section list uses that address.";
  const owner = await db.prepare("SELECT owner_kind FROM path_owners WHERE path = ?").bind(from).first<{ owner_kind: string }>();
  if (owner?.owner_kind === "redirect") return "A redirect from that address already exists.";
  if (owner) return "A post, page or project uses that address, or used it and still redirects from it.";
  return null;
}

/**
 * True while following `to` through the redirects kept now never comes back to `from` and ends within
 * REDIRECT_LIMITS.maxHops. A chain still going after that many hops is refused too, since nobody can
 * tell whether it loops. It is SQL so it can guard the insert in the same batch: two redirects that
 * point at each other, added at the same moment, cannot both pass.
 */
function leadsSomewhere(from: string, to: string): SqlCondition {
  return {
    sql: `NOT EXISTS (
      WITH RECURSIVE targets ("from", "to") AS (SELECT "from", "to" FROM (${ALL_REDIRECTS})),
      chain (path, hops) AS (
        SELECT ?, 0
        UNION ALL
        SELECT targets."to", chain.hops + 1 FROM chain JOIN targets ON targets."from" = chain.path WHERE chain.path != ? AND chain.hops < ?
      )
      SELECT 1 FROM chain WHERE path = ? OR (hops = ? AND EXISTS (SELECT 1 FROM targets WHERE targets."from" = chain.path))
    )`,
    bindings: [to, from, REDIRECT_LIMITS.maxHops, from, REDIRECT_LIMITS.maxHops],
  };
}

const LOOP_MESSAGE = "That redirect would lead back to its own old address, or through more redirects than a browser follows.";

async function makesLoop(db: D1Database, from: string, to: string): Promise<boolean> {
  const check = leadsSomewhere(from, to);
  return (await db.prepare(`SELECT ${check.sql} AS fine`).bind(...check.bindings).first<{ fine: number }>())?.fine !== 1;
}

/** The new address: a path on this site, or a full http or https address elsewhere. */
function newAddress(body: Body, origin: string, adminPath: string): string {
  const value = text(body, "to", { max: REDIRECT_LIMITS.urlChars, min: 1 });
  const path = sitePath(value, origin, "to");
  if (path === null) {
    const url = safeUrl(value);
    if (!url || !/^https?:\/\//i.test(url)) throw badRequest("Enter a path on this site, such as /about, or a full address.", { field: "to" });
    return url;
  }
  if (isReservedPath(path, adminPath) && !LIST_PREFIXES.some((prefix) => isUnderPath(path, prefix))) throw badRequest("A redirect cannot point at the admin, media or generated files.", { field: "to" });
  return path;
}

export interface NewRedirect {
  from: string;
  to: string;
  source: Exclude<RedirectSource, "address_change">;
}

/**
 * Adds a redirect the way Settings › Reading does, for that screen and for an import. The address is
 * claimed first; every later statement runs only once the audit row is written, and that row is
 * written only while the claim is this redirect's, no row for it exists yet and the redirects kept
 * at that moment do not make it loop.
 */
export async function addRedirect(context: ApiContext, redirect: NewRedirect): Promise<"added" | "taken" | "loop"> {
  const { DB } = context.env;
  const auditId = randomId();
  const loopFree = leadsSomewhere(redirect.from, redirect.to);
  const claimed = {
    sql: `EXISTS (SELECT 1 FROM path_owners WHERE path = ? AND owner_kind = 'redirect' AND owner_id = ?) AND NOT EXISTS (SELECT 1 FROM redirects WHERE from_path = ?) AND ${loopFree.sql}`,
    bindings: [redirect.from, redirect.from, redirect.from, ...loopFree.bindings],
  };
  const written = auditRowWritten(auditId);
  const recorded = recordOp(DB, { kind: "redirect", from: redirect.from, to: redirect.to }, `redirect:${randomId()}`, context.session?.user.id ?? null, { sql: written.sql, binds: [...written.bindings] });
  await DB.batch([
    DB.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES (?, 'exact', 'redirect', ?) ON CONFLICT (path) DO NOTHING").bind(redirect.from, redirect.from),
    auditFor(context, { id: auditId, action: "redirect_added", target: redirect.from, outcome: "done" }, claimed),
    DB.prepare(`INSERT INTO redirects (from_path, match, to_url, code, source, created_at) SELECT ?, 'exact', ?, 301, ?, ? WHERE ${written.sql}`).bind(redirect.from, redirect.to, redirect.source, nowIso(), ...written.bindings),
    ...recorded.statements,
  ]);
  if (await DB.prepare("SELECT 1 FROM audit_log WHERE id = ?").bind(auditId).first()) {
    await sendJob(context.env, recorded.jobId);
    return "added";
  }
  // Refused: the claim may have been this request's own, so give the address back.
  await DB.prepare("DELETE FROM path_owners WHERE path = ? AND owner_kind = 'redirect' AND owner_id = ? AND NOT EXISTS (SELECT 1 FROM redirects WHERE from_path = ?)").bind(redirect.from, redirect.from, redirect.from).run();
  return (await makesLoop(DB, redirect.from, redirect.to)) ? "loop" : "taken";
}

async function createRedirect(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const body = asBody(await readJson(context.request, 8_000));
  const origin = context.env.SITE_ORIGIN;
  const from = sitePath(text(body, "from", { max: REDIRECT_LIMITS.urlChars, min: 1 }), origin, "from");
  if (from === null) throw badRequest("The old address must be on this site.", { field: "from" });
  const taken = await oldAddressTaken(context.env.DB, from, context.adminPath);
  if (taken) throw conflict(taken, { field: "from" });
  const to = newAddress(body, origin, context.adminPath);
  if (to === from || (await makesLoop(context.env.DB, from, to))) throw badRequest(LOOP_MESSAGE, { field: "to" });
  const outcome = await addRedirect(context, { from, to, source: "manual" });
  if (outcome === "loop") throw badRequest(LOOP_MESSAGE, { field: "to" });
  if (outcome === "taken") throw conflict("Something else took that address at the same moment. Reload and try again.", { field: "from" });
  return json({ ok: true, from, to }, 201);
}

/**
 * Removes a redirect, after which the old address answers 404. One added by hand or by an import
 * frees its address at once. An entry's old address stays the entry's until its old publications
 * are pruned, so no other entry can take it while a kept site version still points it at the entry.
 */
async function removeRedirect(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const { DB } = context.env;
  const from = sitePath(context.url.searchParams.get("from") ?? "", context.env.SITE_ORIGIN, "from");
  if (from === null) throw notFound();
  const auditId = randomId();
  const written = auditRowWritten(auditId);
  const guard = { sql: written.sql, binds: [...written.bindings] };
  const own = await DB.prepare("SELECT 1 FROM redirects WHERE from_path = ?").bind(from).first();
  const recorded = own ? recordOp(DB, { kind: "redirect", from, to: null }, `redirect:${randomId()}`, context.session?.user.id ?? null, guard) : recordOp(DB, { kind: "drop_redirect", from }, `redirect:${randomId()}`, context.session?.user.id ?? null, guard);
  const exists = own
    ? { sql: "EXISTS (SELECT 1 FROM redirects WHERE from_path = ?)", bindings: [from] }
    : { sql: "EXISTS (SELECT 1 FROM published_state WHERE key = ?)", bindings: [`redirect:${from}`] };
  await DB.batch([
    auditFor(context, { id: auditId, action: "redirect_removed", target: from, outcome: "done" }, exists),
    ...(own
      ? [
          DB.prepare(`DELETE FROM redirects WHERE from_path = ? AND ${written.sql}`).bind(from, ...written.bindings),
          DB.prepare(`DELETE FROM path_owners WHERE path = ? AND owner_kind = 'redirect' AND ${written.sql}`).bind(from, ...written.bindings),
        ]
      : []),
    ...recorded.statements,
  ]);
  if (!(await DB.prepare("SELECT 1 FROM audit_log WHERE id = ?").bind(auditId).first())) throw notFound();
  await sendJob(context.env, recorded.jobId);
  return json({ ok: true });
}

export function redirectRoutes(router: Router<ApiContext>): void {
  router.get("/redirects", listRedirects).post("/redirects", createRedirect).delete("/redirects", removeRedirect);
}
