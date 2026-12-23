// The playground Worker: gives each visitor a copy of Kaku for a while and sends their requests to
// it. The copy itself is in copy.ts; this part holds the visitor's cookie, starts copies and answers
// when there is none.

import { isAssetPath } from "../../src/app";
import { readCookie } from "../../src/auth/sessions";
import { ADMIN_HEADERS, PUBLIC_HEADERS, withHeaders } from "../../src/http/headers";
import { clientIp } from "../../src/http/request";
import { keyedHash, randomToken } from "../../src/lib/crypto";
import { isSameOriginPost } from "../../src/forms/common";
import { limitKey } from "../../src/limiter";
import { ENDED_HEADER } from "./copy";
import { PLAYGROUND, type PlaygroundEnv } from "./env";
import { noticePage, START_PATH } from "./pages";

export { Limiter } from "../../src/limiter";
export { PlaygroundCopy } from "./copy";

const COOKIE = "__Host-kaku_playground";
/** Outlives the copy, so a visitor who comes back the same day reads that the time is up. */
const COOKIE_SECONDS = 24 * 60 * 60;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Where the website's Try Kaku button points. Opening it starts a copy, or returns to the open one. */
const TRY_PATH = "/start";
const NO_STORE = { ...PUBLIC_HEADERS, "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

// Lax, not Strict: the visit that starts a copy comes from another site and is redirected to the admin.
const cookieFor = (token: string): string => `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_SECONDS}`;

const copyFor = (env: PlaygroundEnv, token: string) => env.COPIES.getByName(token);

/** A person opening the address in a browser. Link previews, crawlers and prefetches start nothing. */
const isVisit = (request: Request): boolean =>
  request.method === "GET" && request.headers.get("Sec-Fetch-Mode") === "navigate" && request.headers.get("Sec-Fetch-Dest") === "document" && !request.headers.get("Sec-Purpose")?.includes("prefetch");

async function underLimit(request: Request, env: PlaygroundEnv): Promise<boolean> {
  const { limit, windowMs } = PLAYGROUND.newCopies;
  const counter = env.LIMITER.getByName(`copy:${await keyedHash(env.HASH_SECRET, limitKey({ ip: clientIp(request) }))}`);
  return (await counter.hit(limit, windowMs)).allowed;
}

async function startCopy(request: Request, env: PlaygroundEnv): Promise<Response> {
  if (!(await underLimit(request, env))) return noticePage("busy");
  const token = randomToken();
  try {
    await copyFor(env, token).begin();
  } catch (error) {
    console.error(JSON.stringify({ event: "playground_start_failed", message: error instanceof Error ? error.message : String(error) }));
    return noticePage("failed");
  }
  return new Response(null, { status: 303, headers: { ...NO_STORE, Location: "/ctrl", "Set-Cookie": cookieFor(token) } });
}

/** The answer when the visitor has no open copy: a page for a page, a plain refusal for anything else. */
function withoutCopy(request: Request, hadOne: boolean): Response {
  if (request.method === "GET" && request.headers.get("Accept")?.includes("text/html")) return noticePage(hadOne ? "ended" : "new");
  return withHeaders(Response.json({ error: "playground", message: "This playground has ended. Reload the page to start a new one." }, { status: 410 }), ADMIN_HEADERS);
}

async function route(request: Request, env: PlaygroundEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname !== env.SITE_HOST) return new Response("Not found", { status: 404, headers: NO_STORE });
  const cookie = readCookie(request, COOKIE);
  const token = cookie && TOKEN.test(cookie) ? cookie : null;

  if (url.pathname === START_PATH) {
    if (request.method !== "POST" || !isSameOriginPost(request, env.SITE_ORIGIN)) return withoutCopy(request, false);
    const started = await startCopy(request, env);
    // The old copy goes only once there is a new one to show.
    if (started.status === 303 && token) await copyFor(env, token).end();
    return started;
  }
  if (isAssetPath(url.pathname) || url.pathname.startsWith("/_playground/")) return withHeaders(await env.ASSETS.fetch(request), PUBLIC_HEADERS);
  if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });

  const opensPlayground = url.pathname === TRY_PATH || (url.pathname === "/" && !token);
  if (token && url.pathname === TRY_PATH) {
    const adminPath = await copyFor(env, token).openAdminPath();
    if (adminPath) return new Response(null, { status: 303, headers: { ...NO_STORE, Location: adminPath } });
  } else if (token) {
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
