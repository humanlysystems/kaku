// The playground Worker: gives each visitor a copy of Kaku for a while and sends their requests to
// it. The copy itself is in copy.ts; this part holds the visitor's cookie, starts copies and answers
// when there is none.

import { isAssetPath } from "../../src/app";
import { readCookie } from "../../src/auth/sessions";
import { ADMIN_HEADERS, PUBLIC_HEADERS, withHeaders } from "../../src/http/headers";
import { clientIp } from "../../src/http/request";
import { constantTimeEqual, keyedHash, randomToken } from "../../src/lib/crypto";
import { isSameOriginPost } from "../../src/forms/common";
import { limitKey, type LimitResult } from "../../src/limiter";
import { ENDED_HEADER } from "./copy";
import { PLAYGROUND, type PlaygroundEnv } from "./env";
import { noticePage, START_PATH } from "./pages";

export { Limiter } from "../../src/limiter";

// The playground reaches no other service: a copy's own files are bindings, and anything Kaku would
// fetch from outside (AI, spam checks, a newsletter) is off. Should a route that calls out ever be
// missed in off.ts, its request fails here instead of leaving the playground.
globalThis.fetch = async () => {
  throw new Error("The playground makes no requests to other services.");
};
export { PlaygroundCopy } from "./copy";

const COOKIE = "__Host-kaku_playground";
/** Outlives the copy, so a visitor who comes back the same day reads that the time is up. */
const COOKIE_SECONDS = 24 * 60 * 60;
/** The cookie holds the copy's name and its signature, so a made-up value never wakes an object. */
const SIGNED_NAME = /^([A-Za-z0-9_-]{43})\.([0-9a-f]{64})$/;

/** Where the website's Try Kaku button points. Opening it starts a copy, or returns to the open one. */
const TRY_PATH = "/start";
const NO_STORE = { ...PUBLIC_HEADERS, "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

// Lax, not Strict: the visit that starts a copy comes from another site and is redirected to the admin.
const cookieFor = (signedName: string): string => `${COOKIE}=${signedName}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_SECONDS}`;

const signatureOf = (env: PlaygroundEnv, copyName: string): Promise<string> => keyedHash(env.HASH_SECRET, `copy:${copyName}`);

/** The copy's name from the visitor's cookie, or null when there is none or its signature is wrong. */
async function copyNameFrom(request: Request, env: PlaygroundEnv): Promise<string | null> {
  const parts = SIGNED_NAME.exec(readCookie(request, COOKIE) ?? "");
  if (!parts) return null;
  const [, copyName, signature] = parts as unknown as [string, string, string];
  return constantTimeEqual(signature, await signatureOf(env, copyName)) ? copyName : null;
}

const copyFor = (env: PlaygroundEnv, copyName: string) => env.COPIES.getByName(copyName);

/** Where a visit may come from: typed in, a bookmark, this site, or getkaku.org (the same site). */
const VISIT_SITES = new Set(["none", "same-origin", "same-site"]);

/**
 * A person opening the address in a browser, from getkaku.org or typed in. Link previews, crawlers and
 * prefetches start nothing, and neither does another website sending its own visitors here: they get
 * the page with the Try Kaku button.
 */
const isVisit = (request: Request): boolean =>
  request.method === "GET" &&
  request.headers.get("Sec-Fetch-Mode") === "navigate" &&
  request.headers.get("Sec-Fetch-Dest") === "document" &&
  VISIT_SITES.has(request.headers.get("Sec-Fetch-Site") ?? "") &&
  !request.headers.get("Sec-Purpose")?.includes("prefetch");

/** Counts a new copy against the visitor's network and against every visitor at once. */
async function underLimit(request: Request, env: PlaygroundEnv): Promise<LimitResult> {
  const everyone = env.LIMITER.getByName("copy:all");
  // Looked at first, so while everyone's copies are used up a refused visitor keeps their network's.
  if (!(await everyone.peek(PLAYGROUND.allCopies.limit, PLAYGROUND.allCopies.windowMs))) return { allowed: false, remaining: 0, retryAfterMs: 60_000 };
  const network = env.LIMITER.getByName(`copy:${await keyedHash(env.HASH_SECRET, limitKey({ ip: clientIp(request) }))}`);
  const byNetwork = await network.hit(PLAYGROUND.newCopies.limit, PLAYGROUND.newCopies.windowMs);
  if (!byNetwork.allowed) return byNetwork;
  return everyone.hit(PLAYGROUND.allCopies.limit, PLAYGROUND.allCopies.windowMs);
}

async function startCopy(request: Request, env: PlaygroundEnv): Promise<Response> {
  const limit = await underLimit(request, env);
  if (!limit.allowed) return withHeaders(noticePage("busy"), { "Retry-After": String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))) });
  const copyName = randomToken();
  try {
    await copyFor(env, copyName).begin();
  } catch (error) {
    console.error(JSON.stringify({ event: "playground_start_failed", message: error instanceof Error ? error.message : String(error) }));
    return noticePage("failed");
  }
  return new Response(null, { status: 303, headers: { ...NO_STORE, Location: "/ctrl", "Set-Cookie": cookieFor(`${copyName}.${await signatureOf(env, copyName)}`) } });
}

/** The answer when the visitor has no open copy: a page for a page, a plain refusal for anything else. */
function withoutCopy(request: Request, hadOne: boolean): Response {
  if (request.method === "GET" && request.headers.get("Accept")?.includes("text/html")) return noticePage(hadOne ? "ended" : "new");
  return withHeaders(Response.json({ error: "playground", message: "This playground has ended. Reload the page to start a new one." }, { status: 410 }), ADMIN_HEADERS);
}

async function route(request: Request, env: PlaygroundEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname !== env.SITE_HOST) return new Response("Not found", { status: 404, headers: NO_STORE });
  const token = await copyNameFrom(request, env);

  if (url.pathname === START_PATH) {
    if (request.method !== "POST" || !isSameOriginPost(request, env.SITE_ORIGIN)) return withoutCopy(request, false);
    const started = await startCopy(request, env);
    // The old copy goes only once there is a new one to show.
    if (started.status === 303 && token) await copyFor(env, token).end();
    return started;
  }
  if (isAssetPath(url.pathname) || url.pathname.startsWith("/_playground/")) return withHeaders(await env.ASSETS.fetch(request), PUBLIC_HEADERS);
  // The playground's security contact is the project's own.
  if (url.pathname === "/.well-known/security.txt") return new Response(null, { status: 301, headers: { ...NO_STORE, Location: "https://getkaku.org/.well-known/security.txt" } });
  if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });

  const opensPlayground = url.pathname === TRY_PATH || (url.pathname === "/" && !token);
  const adminPath = token && url.pathname === TRY_PATH ? await copyFor(env, token).openAdminPath() : null;
  // A copy whose admin the visitor moved to TRY_PATH itself is asked for that page like any other.
  if (adminPath && adminPath !== TRY_PATH) return new Response(null, { status: 303, headers: { ...NO_STORE, Location: adminPath } });
  if (token && (url.pathname !== TRY_PATH || adminPath)) {
    const answer = await copyFor(env, token).fetch(request);
    if (!answer.headers.has(ENDED_HEADER)) return withHeaders(answer, { "X-Robots-Tag": "noindex" });
  }
  if (opensPlayground && isVisit(request)) return startCopy(request, env);
  return withoutCopy(request, token !== null && !opensPlayground);
}

export default {
  async fetch(request, env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (error) {
      console.error(JSON.stringify({ event: "playground_error", message: error instanceof Error ? error.message : String(error) }));
      return noticePage("failed");
    }
  },
} satisfies ExportedHandler<PlaygroundEnv>;
