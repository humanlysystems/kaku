// The playground from a visitor's side: a copy starts with the sample site, answers only its own
// visitor, refuses what is off, and is gone once its time is up.

import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCron } from "../../src/cron";
import { PlaygroundCopy } from "../src/copy";
import { PLAYGROUND } from "../src/env";
import { call, ORIGIN, start, submitStart, visit } from "./start";

/** The copy a cookie names: the part before its signature. */
const copyOf = (cookie: string) => env.COPIES.getByName(cookie.split("=")[1]!.split(".")[0]!);

const asVisitor = (cookie: string, path: string, init: RequestInit = {}) => call(path, { ...init, headers: { ...visit, Cookie: cookie, ...(init.headers as Record<string, string>) } });
const api = (cookie: string, method: string, path: string, body?: unknown, admin = "/ctrl") =>
  asVisitor(cookie, `${admin}/api${path}`, { method, headers: { Accept: "application/json", "Content-Type": "application/json", Origin: ORIGIN }, body: body === undefined ? undefined : JSON.stringify(body) });

afterEach(() => vi.restoreAllMocks());

describe("playground", () => {
  it("starts a copy with the sample site, signed in as its owner, and shows the bar", async () => {
    const cookie = await start();
    const me = (await (await api(cookie, "GET", "/me")).json()) as { user: { name: string; role: string } };
    expect(me.user).toMatchObject({ name: "Asha Rao", role: "owner" });

    const posts = (await (await api(cookie, "GET", "/entries?type=post")).json()) as { entries: { title: string; status: string }[] };
    expect(posts.entries.map((entry) => entry.status).sort()).toEqual(["draft", ...Array(8).fill("published"), "scheduled"].sort());

    const home = await asVisitor(cookie, "/");
    const page = await home.text();
    expect(home.status).toBe(200);
    expect(page).toContain("Notes on slow mornings");
    expect(page).toContain('class="pg-bar"');
    expect(page).toContain("Back to admin");
    expect(home.headers.get("Set-Cookie")).toBeNull();

    const admin = await (await asVisitor(cookie, "/ctrl/posts")).text();
    expect(admin).toContain('class="pg-bar"');
    expect(admin).not.toContain("Back to admin");

    const picture = await asVisitor(cookie, "/media/library/sample/valley-morning.webp", { headers: { Accept: "image/webp" } });
    expect(picture.status).toBe(200);
    expect(picture.headers.get("Content-Type")).toBe("image/webp");
  });

  it("keeps each visitor's copy to themselves", async () => {
    const mine = await start("203.0.113.8");
    const theirs = await start("203.0.113.9");
    const list = (await (await api(mine, "GET", "/entries?type=post&status=draft")).json()) as { entries: { id: string; version: number }[] };
    const draft = list.entries[0]!;
    expect((await api(mine, "PUT", `/entries/${draft.id}`, { version: draft.version, title: "Only mine" })).status).toBe(200);
    const other = (await (await api(theirs, "GET", "/entries?type=post&status=draft")).json()) as { entries: { title: string }[] };
    expect(other.entries.map((entry) => entry.title)).not.toContain("Only mine");
  });

  it("publishes a change the visitor makes", async () => {
    const cookie = await start("203.0.113.10");
    const list = (await (await api(cookie, "GET", "/entries?type=post&status=draft")).json()) as { entries: { id: string; version: number }[] };
    const draft = list.entries[0]!;
    const saved = (await (await api(cookie, "PUT", `/entries/${draft.id}`, { version: draft.version, title: "Written in the playground", slug: "written-here" })).json()) as { version: number };
    expect((await api(cookie, "POST", `/entries/${draft.id}/publish`, { version: saved.version })).status).toBe(200);
    // The build runs on the copy's alarm.
    const stub = copyOf(cookie);
    await runDurableObjectAlarm(stub);
    const page = await asVisitor(cookie, "/written-here");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Written in the playground");
  });

  it("takes a post the visitor moves to the trash off their site, and puts it back", async () => {
    const cookie = await start("203.0.113.61");
    const list = (await (await api(cookie, "GET", "/entries?type=post&status=published")).json()) as { entries: { id: string; public_path: string }[] };
    const { id, public_path: path } = list.entries[0]!;
    expect(await (await api(cookie, "DELETE", `/entries/${id}`)).json()).toEqual({ was: "published", live: true, linkedFrom: [] });
    expect((await asVisitor(cookie, path)).status).toBe(404);
    expect(await (await api(cookie, "POST", `/entries/${id}/untrash`, { undo: true })).json()).toEqual({ status: "published", live: true });
    expect((await asVisitor(cookie, path)).status).toBe(200);
  });

  it("exports the site however long ago the last change was", async () => {
    const cookie = await start("203.0.113.15");
    const stub = copyOf(cookie);
    // As if the copy had been open for 20 minutes with no change: Kaku's recent sign-in has lapsed.
    await runInDurableObject(stub, (copy, state) => {
      state.storage.sql.exec("UPDATE sessions SET authenticated_at = ?", new Date(Date.now() - 20 * 60_000).toISOString());
      (copy as unknown as { signedInAt: number }).signedInAt = 0;
    });
    const zip = await api(cookie, "GET", "/export");
    expect(zip.status).toBe(200);
    expect(zip.headers.get("Content-Type")).toContain("zip");
    await zip.arrayBuffer();
  });

  it("lets a visitor back in after longer away than the idle limit", async () => {
    const cookie = await start("203.0.113.77");
    const ended = await runInDurableObject(copyOf(cookie), async (copy, state) => {
      const parts = copy as unknown as { signedInAt: number; siteEnv(): Parameters<typeof runCron>[0] };
      state.storage.sql.exec("UPDATE sessions SET last_seen_at = ?", new Date(Date.now() - 20 * 60_000).toISOString());
      await runCron(parts.siteEnv());
      parts.signedInAt = 0;
      return state.storage.sql.exec("SELECT COUNT(*) AS n FROM sessions WHERE ended_at IS NOT NULL").one().n;
    });
    expect(ended).toBeGreaterThan(0);
    expect((await api(cookie, "GET", "/me")).status).toBe(200);
  });

  it("sends Try Kaku back to the open copy's admin", async () => {
    const cookie = await start("203.0.113.16");
    const again = await call("/start", { headers: { ...visit, Cookie: cookie } });
    expect(again.status).toBe(303);
    expect(again.headers.get("Location")).toBe("/ctrl");
    expect(again.headers.get("Set-Cookie")).toBeNull();
  });

  it("shows a theme preview without a second bar inside the admin's frame", async () => {
    const cookie = await start("203.0.113.22");
    const framed = await asVisitor(cookie, "/ctrl/theme-preview/night", { headers: { "Sec-Fetch-Dest": "iframe" } });
    expect(framed.status).toBe(200);
    expect(framed.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'self'");
    const page = await framed.text();
    expect(page).toContain("Notes on slow mornings");
    expect(page).not.toContain("pg-bar");
    expect(await (await asVisitor(cookie, "/")).text()).toContain("pg-bar");
  });

  it("starts nothing by itself when another website sends its visitors to /start", async () => {
    const answer = await call("/start", { headers: { ...visit, "Sec-Fetch-Site": "cross-site", "CF-Connecting-IP": "203.0.113.21" } });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("Set-Cookie")).toBeNull();
    const page = await answer.text();
    expect(page).toContain("Try Kaku");
    expect(page).not.toContain("data-auto-start");
  });

  it("starts no copy unless the bot check passes, and logs the failure without the address", async () => {
    const logged = vi.spyOn(console, "log");
    const failed = await submitStart("203.0.113.23", "fail-token");
    expect(failed.status).toBe(400);
    expect(failed.headers.get("Set-Cookie")).toBeNull();
    expect(await failed.text()).toContain("The bot check did not pass");
    expect((await submitStart("203.0.113.23", "")).status).toBe(400);
    const lines = logged.mock.calls.map((args) => String(args[0]));
    expect(lines.some((line) => line.includes('"event":"playground_bot_check_failed"'))).toBe(true);
    expect(lines.join("\n")).not.toContain("203.0.113.23");
    // The failed checks charged nothing: this network still has its playground for the day.
    expect((await submitStart("203.0.113.23")).status).toBe(303);
  });

  it("answers a cookie whose signature is wrong as if there were none", async () => {
    const cookie = await start("203.0.113.17");
    const forged = cookie.replace(/\.[0-9a-f]{64}$/, `.${"0".repeat(64)}`);
    const logged = vi.spyOn(console, "log");
    const answer = await asVisitor(forged, "/ctrl");
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("Try Kaku");
    const lines = logged.mock.calls.map((args) => String(args[0])).join("\n");
    expect(lines).toContain('"event":"playground_bad_cookie"');
    expect(lines).not.toContain(forged.split("=")[1]!.slice(0, 20));
  });

  it("reaches no other service, even through a route off.ts does not list", async () => {
    const cookie = await start("203.0.113.18");
    await expect(runInDurableObject(copyOf(cookie), () => fetch("https://example.com/"))).rejects.toThrow("no requests to other services");
  });

  it("points to the project's security contact", async () => {
    const answer = await call("/.well-known/security.txt");
    expect(answer.status).toBe(301);
    expect(answer.headers.get("Location")).toBe("https://getkaku.org/.well-known/security.txt");
  });

  it("follows the admin to a new address, even to the Try Kaku address itself", async () => {
    const cookie = await start("203.0.113.19");
    const moveAdmin = async (from: string, to: string) => {
      const { settings } = (await (await api(cookie, "GET", "/settings", undefined, from)).json()) as { settings: { security: Record<string, unknown> } };
      expect((await api(cookie, "PUT", "/settings/security", { ...settings.security, adminPath: to }, from)).status).toBe(200);
      await runDurableObjectAlarm(copyOf(cookie));
    };
    await moveAdmin("/ctrl", "/manage");
    expect((await call("/start", { headers: { ...visit, Cookie: cookie } })).headers.get("Location")).toBe("/manage");

    await moveAdmin("/manage", "/start");
    const admin = await call("/start", { headers: { ...visit, Cookie: cookie } });
    expect(admin.status).toBe(200);
    expect(await admin.text()).toContain('class="pg-bar"');
  });

  it("refuses changes at any /<word>/api/ address, but opens public pages there", async () => {
    const cookie = await start("203.0.113.20");
    expect((await api(cookie, "POST", "/ai/write", {}, "/journal")).status).toBe(403);
    const page = await asVisitor(cookie, "/journal/api/integrations/ai/openai/models");
    expect(page.status).toBe(404);
  });

  it("refuses what is off, with a reason", async () => {
    const cookie = await start("203.0.113.11");
    for (const [method, path] of [["POST", "/media?filename=a.png&place=library"], ["POST", "/appearance/fonts"], ["POST", "/users/invite"], ["POST", "/me/passkeys/options"], ["POST", "/auth/logout"], ["PUT", "/integrations/akismet"], ["POST", "/ai/write"], ["POST", "/integrations/akismet/verify"]] as const) {
      const answer = await api(cookie, method, path, {});
      expect(answer.status, `${method} ${path}`).toBe(403);
      expect(answer.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(((await answer.json()) as { error: string }).error).toBe("playground");
    }
    const users = (await (await api(cookie, "GET", "/users")).json()) as { users: unknown[]; invitesOff: { title: string } };
    expect(users.users).toHaveLength(2);
    expect(users.invitesOff.title).toBe("Invites are off in the playground.");
  });

  it("ends 30 minutes after it starts, and deletes everything then", async () => {
    const cookie = await start("203.0.113.12");
    const stub = copyOf(cookie);
    const { endsAt, alarmAt } = await runInDurableObject(stub, async (_copy, state) => ({ endsAt: state.storage.kv.get<number>("endsAt")!, alarmAt: (await state.storage.getAlarm())! }));
    expect(Math.abs(endsAt - Date.now() - 30 * 60_000)).toBeLessThan(10_000);
    expect(alarmAt).toBeLessThanOrEqual(endsAt);

    // Each alarm before the end points the next one no later than the end.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runInDurableObject(stub, async (_copy, state) => (await state.storage.getAlarm())! <= endsAt)).toBe(true);

    // The end alarm itself: its time has come.
    await runInDurableObject(stub, (_copy, state) => state.storage.kv.put("endsAt", Date.now() - 1));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const left = await runInDurableObject(stub, async (_copy, state) => ({
      tables: state.storage.sql.exec("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").one().n,
      keys: [...state.storage.kv.list()].length,
      alarm: await state.storage.getAlarm(),
    }));
    expect(left).toEqual({ tables: 0, keys: 0, alarm: null });
    const ended = await asVisitor(cookie, "/ctrl");
    expect(ended.status).toBe(410);
    expect(await ended.text()).toContain("Your 30 minutes are up");
  });

  it("starts nothing for a link preview, and gives each network one playground a day", async () => {
    const preview = await call("/start", { headers: { Accept: "text/html", "CF-Connecting-IP": "203.0.113.13" } });
    expect(preview.status).toBe(200);
    expect(preview.headers.get("Set-Cookie")).toBeNull();
    expect(await preview.text()).not.toContain("data-auto-start");
    const logged = vi.spyOn(console, "log");
    const first = await start("203.0.113.14");
    const again = await submitStart("203.0.113.14", "pass-token", first);
    expect(again.status).toBe(429);
    expect(again.headers.get("Set-Cookie")).toBeNull();
    expect(Number(again.headers.get("Retry-After"))).toBeGreaterThan(23 * 60 * 60);
    const page = await again.text();
    expect(page).toContain("today’s playground");
    expect(page).not.toContain("<form");
    expect(logged.mock.calls.map((args) => String(args[0])).join("\n")).toContain('"reason":"network_daily"');
    // The refused start left the open copy alone.
    expect((await asVisitor(first, "/ctrl")).status).toBe(200);
  });

  it("gives one playground to a network that sends two starts at once", async () => {
    const answers = await Promise.all([submitStart("203.0.113.24"), submitStart("203.0.113.24")]);
    expect(answers.map((answer) => [answer.status, answer.headers.has("Set-Cookie")]).sort()).toEqual([[303, true], [429, false]]);
  });

  it("charges nobody for a start that fails or is refused", async () => {
    const everyone = env.LIMITER.getByName("copy:all");
    const started = () => runInDurableObject(everyone, (_limiter, state) => state.storage.kv.get<number[]>("hits")?.length ?? 0);
    const before = await started();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Fail inside the RPC so the runtime never has to report the private exception.
    vi.spyOn(PlaygroundCopy.prototype as unknown as { make(): Promise<void> }, "make").mockRejectedValueOnce(new Error("No room"));
    const failed = await submitStart("203.0.113.25");
    expect(JSON.stringify(log.mock.calls)).toContain("playground_start_failed");
    expect(JSON.stringify(log.mock.calls)).not.toContain("No room");
    expect(failed.headers.get("Set-Cookie")).toBeNull();
    expect(await started()).toBe(before);
    expect((await submitStart("203.0.113.25")).status).toBe(303);
    expect((await submitStart("203.0.113.25")).status).toBe(429);
    expect(await started()).toBe(before + 1);
  });

  // Last, since it uses up the hour's copies for everyone.
  it("caps new copies across all networks", async () => {
    const { limit, windowMs } = PLAYGROUND.allCopies;
    const everyone = env.LIMITER.getByName("copy:all");
    while ((await everyone.hit(limit, windowMs)).allowed);
    const refused = await submitStart("198.51.100.1");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Set-Cookie")).toBeNull();
    expect(await refused.text()).toContain("The playground is busy");
  });
});
