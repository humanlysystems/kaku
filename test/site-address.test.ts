// Kaku has no address setting: it answers at every address Cloudflare sends it, and keeps the domain its owner connects.

import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, beforeEach, expect, it } from "vitest";
import { atKeptAddress, forgetAddresses } from "../src/address";
import { handleRequest } from "../src/app";
import { ADDRESS_KEY, readSiteState } from "../src/db/site-state";
import { forgetPointer, POINTER_KEY } from "../src/publisher/pointer";
import { cookieFrom, inviteToken, publishEntry, settleSite, signedInAs } from "./helpers";

const START = "https://kaku.someone.workers.dev";
const DOMAIN = "https://example.com";
const OTHER = "https://another.example";
/** The Worker's own env, which names no address. */
const workerEnv = { ...env, SITE_HOST: undefined, SITE_ORIGIN: undefined } as unknown as Env;

async function visit(address: string, init: RequestInit = {}, siteEnv = workerEnv): Promise<Response> {
  const ctx = createExecutionContext();
  const answer = await handleRequest(new Request(address, { redirect: "manual", ...init }), siteEnv, ctx);
  await waitOnExecutionContext(ctx);
  return answer;
}
const kept = () => readSiteState(env.DB, ADDRESS_KEY);
const drawnAt = async () => ((await (await env.MEDIA.get(POINTER_KEY))!.json()) as { origin?: string }).origin;
const redraws = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE idempotency_key LIKE 'redraw:address:%'").first<{ n: number }>())!.n;

async function signIn(origin: string, email: string, role: "owner" | "editor"): Promise<string> {
  const body = JSON.stringify({ token: await inviteToken(email, role), name: "Test" });
  const answer = await visit(`${origin}/ctrl/api/auth/invite`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "CF-Connecting-IP": "2001:db8:aaaa::1" }, body });
  expect(answer.status).toBe(200);
  return cookieFrom(answer);
}

/** The site as its owner has it before a domain is connected. */
async function startAt(origin: string): Promise<void> {
  await settleSite();
  await env.DB.prepare("DELETE FROM reader_head").run();
  const { origin: _drawnAt, ...pointer } = (await (await env.MEDIA.get(POINTER_KEY))!.json()) as { origin?: string };
  await env.MEDIA.put(POINTER_KEY, JSON.stringify(pointer));
  forgetPointer();
  forgetAddresses();
  await env.DB.batch([env.DB.prepare("DELETE FROM site_state WHERE key = ?").bind(ADDRESS_KEY), env.DB.prepare("DELETE FROM publish_jobs WHERE idempotency_key LIKE 'redraw:%'")]);
  await visit(origin);
  await settleSite();
  expect([await kept(), await drawnAt()]).toEqual([origin, origin]);
}

beforeAll(async () => {
  await publishEntry(await signedInAs("address@example.com", "owner"), "post", "hello");
  await settleSite();
});
beforeEach(() => startAt(START));

it("moves to a connected domain on the first visit there, which already gets the page", async () => {
  expect((await visit(`${DOMAIN}/hello`)).status).toBe(200);
  expect(await kept()).toBe(DOMAIN);
  await settleSite();
  expect(await drawnAt()).toBe(DOMAIN);
  const page = await (await visit(`${DOMAIN}/hello`)).text();
  expect(page).toContain(`${DOMAIN}/hello`);
  expect(page).not.toContain("workers.dev");
  expect(await (await visit(`${DOMAIN}/sitemap.xml`)).text()).toContain(`${DOMAIN}/hello`);
});

it("draws the site once for a new domain, however many visits come, and stays there when workers.dev is opened", async () => {
  await Promise.all([visit(DOMAIN), visit(`${DOMAIN}/hello`), visit(DOMAIN)]);
  await settleSite();
  const drawn = await redraws();
  forgetAddresses();
  expect((await visit(`${START}/hello`)).status).toBe(200);
  await visit(DOMAIN);
  expect([await kept(), await redraws()]).toEqual([DOMAIN, drawn]);
});

it("sends www to the domain and http to https, with the path and query", async () => {
  await visit(DOMAIN);
  await settleSite();
  const goesTo = async (address: string) => {
    const answer = await visit(address);
    return [answer.status, answer.headers.get("Location")];
  };
  expect(await goesTo("https://www.example.com/hello?a=1")).toEqual([308, `${DOMAIN}/hello?a=1`]);
  expect(await goesTo("https://www.example.com/ctrl")).toEqual([308, `${DOMAIN}/ctrl`]);
  expect(await goesTo("http://example.com/hello")).toEqual([308, `${DOMAIN}/hello`]);
});

it("answers on www while it is the only domain, and moves to the domain itself once that is connected", async () => {
  expect((await visit("https://www.example.com/hello")).status).toBe(200);
  await settleSite();
  expect(await kept()).toBe("https://www.example.com");
  expect((await visit(`${DOMAIN}/hello`)).status).toBe(200);
  expect(await kept()).toBe(DOMAIN);
});

it("only moves to another custom domain after an explicit owner action", async () => {
  await visit(DOMAIN);
  await settleSite();
  expect((await visit(`${OTHER}/hello`)).status).toBe(200);
  await signIn(OTHER, "address-editor@example.com", "editor");
  expect(await kept()).toBe(DOMAIN);
  const cookie = await signIn(OTHER, "address-owner@example.com", "owner");
  expect(await kept()).toBe(DOMAIN);
  const move = await visit(`${OTHER}/ctrl/api/settings/use-domain`, { method: "POST", headers: { Cookie: cookie, Origin: OTHER, "Content-Type": "application/json" }, body: JSON.stringify({ previous: DOMAIN }) });
  expect(move.status).toBe(200);
  expect(await kept()).toBe(OTHER);
  await settleSite();
  expect(await drawnAt()).toBe(OTHER);
});

it("keeps the origin and query when normalising admin document navigation", async () => {
  for (const [from, to] of [["//ctrl/", "/ctrl/"], ["/ctrl//posts", "/ctrl/posts"]]) {
    const answer = await visit(`${START}${from}?next=a//b`);
    expect(answer.status).toBe(308);
    expect(answer.headers.get("Location")).toBe(`${START}${to}?next=a//b`);
  }
});

it("accepts a change only from the address it was sent to", async () => {
  await visit(DOMAIN);
  const answer = await visit(`${DOMAIN}/ctrl/api/auth/logout`, { method: "POST", headers: { Origin: OTHER, "Content-Type": "application/json" }, body: "{}" });
  expect(answer.status).toBe(403);
});

it("gives mail and scheduled work the kept address", async () => {
  await visit(DOMAIN);
  expect(await atKeptAddress(workerEnv)).toMatchObject({ SITE_HOST: "example.com", SITE_ORIGIN: DOMAIN });
});

it("still knows the address when a restored database lacks it", async () => {
  await visit(DOMAIN);
  await settleSite();
  await env.DB.prepare("DELETE FROM site_state WHERE key = ?").bind(ADDRESS_KEY).run();
  expect((await atKeptAddress(workerEnv)).SITE_ORIGIN).toBe(DOMAIN);
});

it("redirects www at once on a site updated from 1.2, and draws it once at the address its config names", async () => {
  await env.DB.prepare("DELETE FROM site_state WHERE key = ?").bind(ADDRESS_KEY).run();
  await env.DB.prepare("DELETE FROM reader_head").run();
  const { origin: _drawnAt, ...older } = (await (await env.MEDIA.get(POINTER_KEY))!.json()) as { origin?: string };
  await env.MEDIA.put(POINTER_KEY, JSON.stringify(older));
  forgetPointer();
  forgetAddresses();
  const updated = { ...workerEnv, SITE_HOST: "example.com", SITE_ORIGIN: DOMAIN } as Env;
  const before = await redraws();
  const answer = await visit("https://www.example.com/hello", {}, updated);
  expect([answer.status, answer.headers.get("Location")]).toEqual([308, `${DOMAIN}/hello`]);
  expect((await visit(`${DOMAIN}/hello`, {}, updated)).status).toBe(200);
  await visit(DOMAIN, {}, updated);
  expect([await kept(), await redraws()]).toEqual([DOMAIN, before + 1]);
  await settleSite();
  expect(await drawnAt()).toBe(DOMAIN);
  expect(await (await visit(`${DOMAIN}/feed.xml`, {}, updated)).text()).not.toContain("workers.dev");
});
