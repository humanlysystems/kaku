import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

interface Dashboard {
  recent: { id: string; updateFailed: boolean }[];
  messages: { name: string; text: string; translated_from: string | null }[];
  projectGroups: string[];
  failedUpdates: number;
  waitingUpdates: number;
  lastFailure: { error: string; kind: string; entry: { id: string; type: string; title: string } | null; visitorsSee: { publishedAt: string; firstVersion: number } | null } | null;
}

const dashboard = async (cookie: string): Promise<Dashboard> => (await (await call("/ctrl/api/dashboard", { cookie })).json()) as Dashboard;

/** Publishes an entry again and leaves that update as one the Publisher gave up on. */
async function failNextUpdate(cookie: string, id: string): Promise<void> {
  const { entry } = (await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number } };
  expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie, body: { version: entry.version } })).status).toBe(200);
  await env.DB.prepare("UPDATE publish_jobs SET status = 'failed', attempts = 3, error = 'R2 did not answer.' WHERE status IN ('waiting', 'building')").run();
}

describe("an update that failed", () => {
  let owner: string;
  let post: string;

  beforeEach(async () => {
    owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    post = await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`);
    await settleSite();
  });

  it("names the post and the copy visitors still see, and Retry now publishes it", async () => {
    expect((await dashboard(owner)).lastFailure).toBeNull();
    await failNextUpdate(owner, post);

    const failed = await dashboard(owner);
    expect(failed.failedUpdates).toBe(1);
    expect(failed.waitingUpdates).toBe(0);
    expect(failed.lastFailure).toMatchObject({ error: "R2 did not answer.", kind: "publish", entry: { id: post, type: "post" } });
    expect(failed.lastFailure?.visitorsSee?.firstVersion).toBeGreaterThan(0);
    expect(failed.recent.find((row) => row.id === post)?.updateFailed).toBe(true);

    expect((await call("/ctrl/api/dashboard/retry", { method: "POST", cookie: owner })).status).toBe(202);
    await settleSite();
    const settled = await dashboard(owner);
    expect(settled.lastFailure).toBeNull();
    expect(settled.recent.find((row) => row.id === post)?.updateFailed).toBe(false);
    expect((await call("/ctrl/api/dashboard/retry", { method: "POST", cookie: owner })).status).toBe(409);
  });

  it("is forgotten once a newer site version includes it", async () => {
    await failNextUpdate(owner, post);
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`);
    await settleSite();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status = 'failed' AND entry_id = ?").bind(post).first()).toEqual({ n: 1 });
    expect((await dashboard(owner)).lastFailure).toBeNull();
  });

  it("does not tell an author whose post it was", async () => {
    await failNextUpdate(owner, post);
    const author = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "author");
    const seen = await dashboard(author);
    expect(seen.failedUpdates).toBe(1);
    expect(seen.lastFailure).toMatchObject({ entry: null, visitorsSee: null });
    await env.DB.prepare("DELETE FROM publish_jobs WHERE status = 'failed'").run();
  });
});

describe("the dashboard's lists", () => {
  it("shows a translated message in the owner's language and says what it was", async () => {
    const editor = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "editor");
    const insert = "INSERT INTO messages (id, name, email, email_hash, body, body_translated, language, status, created_at, ip_hash) VALUES (?, ?, 'a@mail.example', 'h', ?, ?, ?, 'new', ?, 'ip')";
    await env.DB.batch([
      env.DB.prepare(insert).bind(crypto.randomUUID(), "Iker", "Hola", "Hello", "es", "2099-01-02T00:00:00.000Z"),
      env.DB.prepare(insert).bind(crypto.randomUUID(), "Pia", "x".repeat(900), null, "en", "2099-01-01T00:00:00.000Z"),
    ]);
    const { messages } = await dashboard(editor);
    expect(messages[0]).toMatchObject({ name: "Iker", text: "Hello", translated_from: "es" });
    expect(messages[1]).toMatchObject({ name: "Pia", translated_from: null });
    expect(messages[1]?.text).toHaveLength(400);
  });

  it("lists project groups in the owner's order", async () => {
    const owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    for (const [index, group] of ["Writing", "Apps", "Writing"].entries()) {
      const { id } = (await (await call("/ctrl/api/entries", { body: { type: "project" }, cookie: owner })).json()) as { id: string };
      await env.DB.prepare("UPDATE entries SET fields_json = ?, menu_order = ? WHERE id = ?").bind(JSON.stringify({ group }), index, id).run();
    }
    expect((await dashboard(owner)).projectGroups).toEqual(["Writing", "Apps"]);
  });
});
