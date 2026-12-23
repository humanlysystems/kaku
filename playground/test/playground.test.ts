// The playground from a visitor's side: a copy starts with the sample site, answers only its own
// visitor, refuses what is off, and is gone once its time is up.

import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const ORIGIN = "http://localhost:8810";
const visit = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", Accept: "text/html" };

const call = (path: string, init: RequestInit = {}) => exports.default.fetch(new Request(`${ORIGIN}${path}`, { redirect: "manual", ...init }));

/** Starts a copy as a browser would and returns its cookie. */
async function start(ip = "203.0.113.7"): Promise<string> {
  const answer = await call("/start", { headers: { ...visit, "CF-Connecting-IP": ip } });
  expect(answer.status).toBe(303);
  expect(answer.headers.get("Location")).toBe("/ctrl");
  const cookie = answer.headers.get("Set-Cookie") ?? "";
  expect(cookie).toMatch(/^__Host-kaku_playground=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax/);
  return cookie.split(";")[0]!;
}

const asVisitor = (cookie: string, path: string, init: RequestInit = {}) => call(path, { ...init, headers: { ...visit, Cookie: cookie, ...(init.headers as Record<string, string>) } });
const api = (cookie: string, method: string, path: string, body?: unknown) =>
  asVisitor(cookie, `/ctrl/api${path}`, { method, headers: { Accept: "application/json", "Content-Type": "application/json", Origin: ORIGIN }, body: body === undefined ? undefined : JSON.stringify(body) });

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
    const stub = env.COPIES.getByName((cookie.split("=")[1])!);
    await runDurableObjectAlarm(stub);
    const page = await asVisitor(cookie, "/written-here");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Written in the playground");
  });

  it("refuses what is off, with a reason", async () => {
    const cookie = await start("203.0.113.11");
    for (const [method, path] of [["POST", "/media?filename=a.png&place=library"], ["POST", "/users/invite"], ["POST", "/me/passkeys/options"], ["POST", "/auth/logout"], ["PUT", "/integrations/akismet"], ["POST", "/ai/write"]] as const) {
      const answer = await api(cookie, method, path, {});
      expect(answer.status, `${method} ${path}`).toBe(403);
      expect(((await answer.json()) as { error: string }).error).toBe("playground");
    }
    const users = (await (await api(cookie, "GET", "/users")).json()) as { users: unknown[]; invitesOff: { title: string } };
    expect(users.users).toHaveLength(2);
    expect(users.invitesOff.title).toBe("Invites are off in the playground.");
  });

  it("deletes the copy when its time is up and says so", async () => {
    const cookie = await start("203.0.113.12");
    const stub = env.COPIES.getByName((cookie.split("=")[1])!);
    await runInDurableObject(stub, (_copy, state) => state.storage.kv.put("endsAt", Date.now() - 1));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runInDurableObject(stub, (_copy, state) => state.storage.sql.exec("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").one().n)).toBe(0);
    const ended = await asVisitor(cookie, "/ctrl");
    expect(ended.status).toBe(410);
    expect(await ended.text()).toContain("Your 30 minutes are up");
  });

  it("starts nothing for a link preview, and caps new copies per network", async () => {
    const preview = await call("/start", { headers: { Accept: "text/html", "CF-Connecting-IP": "203.0.113.13" } });
    expect(preview.status).toBe(200);
    expect(preview.headers.get("Set-Cookie")).toBeNull();
    for (let made = 0; made < 20; made++) await start("203.0.113.14");
    const refused = await call("/start", { headers: { ...visit, "CF-Connecting-IP": "203.0.113.14" } });
    expect(refused.status).toBe(429);
    // Twenty-one copies, each with the whole sample site built.
  }, 60_000);
});
