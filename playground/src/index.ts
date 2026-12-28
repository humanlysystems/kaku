// The playground Worker: gives each visitor a copy of Kaku for a while and sends their requests to
// it. The copy itself is in copy.ts; this part holds the visitor's cookie, starts copies and answers
// when there is none.

import { isAssetPath } from "../../src/app";
import { readCookie } from "../../src/auth/sessions";
import { ADMIN_HEADERS, PUBLIC_HEADERS, withHeaders } from "../../src/http/headers";
import { clientIp } from "../../src/http/request";
import { constantTimeEqual, keyedHash, randomToken } from "../../src/lib/crypto";
import { isSameOriginPost } from "../../src/forms/common";
import { checkTurnstile } from "../../src/auth/turnstile";
import { HttpError } from "../../src/http/respond";
import { limitKey } from "../../src/limiter";
import { ENDED_HEADER } from "./copy";
import { PLAYGROUND, type PlaygroundEnv } from "./env";
import { noticePage, type NoticeKind, START_PATH, TURNSTILE_FIELD } from "./pages";

export { Limiter } from "../../src/limiter";

/** The one request that leaves the playground: the start page's bot check, kept before fetch is blocked. */
const outsideFetch: typeof fetch = globalThis.fetch.bind(globalThis);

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
  if (constantTimeEqual(signature, await signatureOf(env, copyName))) return copyName;
  // Someone may be guessing copy names. The log carries no address and no part of the cookie.
  logEvent("playground_bad_cookie");
  return null;
}

/** A structured log line without the visitor's address: these mark abuse, not a person. */
const logEvent = (event: string, details: Record<string, string> = {}): void => console.log(JSON.stringify({ event, ...details }));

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

/** How long the busy page asks a visitor to wait while everyone's copies are used up. */
const BUSY_RETRY_SECONDS = 300;

/** The two counters a new copy is charged to: the visitor's network (one a day) and everyone's (an hourly cap). */
async function startCounters(request: Request, env: PlaygroundEnv) {
  const network = env.LIMITER.getByName(`copy:${await keyedHash(env.HASH_SECRET, limitKey({ ip: clientIp(request) }))}`);
  return { network, everyone: env.LIMITER.getByName("copy:all") };
}

const refusal = (kind: NoticeKind, retryAfterSeconds: number, env: PlaygroundEnv): Response => withHeaders(noticePage(kind, { siteKey: env.TURNSTILE_SITE_KEY }), { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds))) });

/** Checks the Turnstile token the start form sent; null when it passed, else the page that says why not. */
async function botCheckRefusal(request: Request, env: PlaygroundEnv): Promise<Response | null> {
  const token = (await request.formData()).get(TURNSTILE_FIELD);
  try {
    await checkTurnstile({ secret: env.TURNSTILE_SECRET, siteHost: env.SITE_HOST, token: typeof token === "string" ? token : "", action: PLAYGROUND.startAction, ip: clientIp(request) }, outsideFetch);
    return null;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    logEvent("playground_bot_check_failed", { code: error.code });
    // A check that is not set up or cannot be reached is not the visitor's doing.
    return error.status === 503 ? noticePage("failed") : noticePage("botCheck", { siteKey: env.TURNSTILE_SITE_KEY });
  }
}

/**
 * Starts a copy for a visitor whose bot check passed. Both counters are only looked at before the copy
 * starts and charged once it has, so a start that fails on our side costs the visitor nothing. Each
 * start needs a fresh Turnstile token, which keeps two at once from slipping past the daily count.
 */
async function startCopy(request: Request, env: PlaygroundEnv): Promise<Response> {
  const { network, everyone } = await startCounters(request, env);
  if (!(await everyone.peek(PLAYGROUND.allCopies.limit, PLAYGROUND.allCopies.windowMs))) {
    logEvent("playground_refused", { reason: "everyone" });
    return refusal("busy", BUSY_RETRY_SECONDS, env);
  }
  if (!(await network.peek(PLAYGROUND.newCopies.limit, PLAYGROUND.newCopies.windowMs))) {
    logEvent("playground_refused", { reason: "network_daily" });
    return refusal("daily", PLAYGROUND.newCopies.windowMs / 1000, env);
  }
  const copyName = randomToken();
  try {
    await copyFor(env, copyName).begin();
  } catch (error) {
    console.error(JSON.stringify({ event: "playground_start_failed", message: error instanceof Error ? error.message : String(error) }));
    return noticePage("failed", { siteKey: env.TURNSTILE_SITE_KEY });
  }
  await Promise.all([network.hit(PLAYGROUND.newCopies.limit, PLAYGROUND.newCopies.windowMs), everyone.hit(PLAYGROUND.allCopies.limit, PLAYGROUND.allCopies.windowMs)]);
  return new Response(null, { status: 303, headers: { ...NO_STORE, Location: "/ctrl", "Set-Cookie": cookieFor(`${copyName}.${await signatureOf(env, copyName)}`) } });
}

/** The answer when the visitor has no open copy: a page for a page, a plain refusal for anything else. */
function withoutCopy(request: Request, env: PlaygroundEnv, hadOne: boolean): Response {
  if (request.method === "GET" && request.headers.get("Accept")?.includes("text/html")) return noticePage(hadOne ? "ended" : "new", { siteKey: env.TURNSTILE_SITE_KEY });
  return withHeaders(Response.json({ error: "playground", message: "This playground has ended. Each network gets one a day, so come back tomorrow." }, { status: 410 }), ADMIN_HEADERS);
}

async function route(request: Request, env: PlaygroundEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname !== env.SITE_HOST) return new Response("Not found", { status: 404, headers: NO_STORE });
  const token = await copyNameFrom(request, env);

  if (url.pathname === START_PATH) {
    if (request.method !== "POST" || !isSameOriginPost(request, env.SITE_ORIGIN)) return withoutCopy(request, env, false);
    const notChecked = await botCheckRefusal(request, env);
    if (notChecked) return notChecked;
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
  // Try Kaku shows the start page, which starts the copy by itself once the bot check passes. Another
  // website's visitors, link previews and prefetches get the same page without starting anything.
  if (opensPlayground) return noticePage("new", { siteKey: env.TURNSTILE_SITE_KEY, autoStart: isVisit(request) });
  return withoutCopy(request, env, token !== null && !opensPlayground);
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
