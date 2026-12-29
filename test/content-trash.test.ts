// The trash of posts, notes, pages and projects: moving there takes an entry off the site, Restore brings it back
// as a draft, Undo puts it back as it was, and after 30 days it is deleted for good.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { purgeExpiredEntries } from "../src/content/trash";
import { settleEntries } from "../src/publisher/state";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

let owner = "";
let author = "";
beforeAll(async () => {
  owner = await signedInAs("trash-owner@example.com", "owner");
  author = await signedInAs("trash-author@example.com", "author");
});

interface Listed { id: string; title: string; was: string; deleted_at: string; live_path: string }
const api = async <T>(path: string, options: Parameters<typeof call>[1] = {}): Promise<{ status: number; data: T }> => {
  const response = await call(`/ctrl/api${path}`, { cookie: owner, ...options });
  return { status: response.status, data: (await response.json()) as T };
};
const trashed = async (type = "post", cookie = owner) => (await api<{ entries: Listed[]; total: number; counts: Record<string, number> }>(`/entries?type=${type}&status=trash`, { cookie })).data;
const entry = async (id: string) => (await api<{ entry: Record<string, unknown> & { version: number } }>(`/entries/${id}`)).data.entry;
const move = (id: string, cookie = owner) => api<{ was: string; live: boolean }>(`/entries/${id}`, { method: "DELETE", cookie });
const restore = (id: string, undo = false, cookie = owner) => api<{ status: string; live: boolean }>(`/entries/${id}/untrash`, { cookie, body: { undo } });
const pageStatus = async (path: string) => (await call(path)).status;

async function draft(title: string, cookie = owner): Promise<string> {
  const { data } = await api<{ id: string }>("/entries", { cookie, body: { type: "post" } });
  await api(`/entries/${data.id}`, { method: "PUT", cookie, body: { version: 1, title, slug: title.toLowerCase().replaceAll(" ", "-") } });
  return data.id;
}

describe("the trash", () => {
  it("takes a published post off the site and lists it", async () => {
    const id = await publishEntry(owner, "post", "gone-post");
    await settleSite();
    expect(await pageStatus("/gone-post")).toBe(200);
    expect((await move(id)).data.was).toBe("published");
    await settleSite();
    expect(await pageStatus("/gone-post")).toBe(404);
    const list = await trashed();
    expect(list.entries.find((row) => row.id === id)).toMatchObject({ was: "published", live_path: "/gone-post" });
    expect(list.counts.trash).toBe(list.total);
    expect((await api<{ entries: Listed[] }>("/entries?type=post")).data.entries.some((row) => row.id === id)).toBe(false);
  });

  it("restores a published post as a draft with its text, address and labels", async () => {
    const id = await publishEntry(owner, "post", "back-as-draft", { tags: ["Kept"] });
    await move(id);
    expect((await restore(id)).data.status).toBe("draft");
    await settleSite();
    expect(await entry(id)).toMatchObject({ status: "draft", slug: "back-as-draft", public_path: "/back-as-draft" });
    expect(await pageStatus("/back-as-draft")).toBe(404);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM entry_terms WHERE entry_id = ?").bind(id).first<{ n: number }>())?.n).toBe(1);
  });

  it("undoes a move: the published copy is back, and a newer draft stays unpublished", async () => {
    const id = await publishEntry(owner, "post", "undo-me", { title: "Published title" });
    const { version } = await entry(id);
    await api(`/entries/${id}`, { method: "PUT", body: { version, title: "Newer title" } });
    await move(id);
    await settleSite();
    expect((await restore(id, true)).data.status).toBe("published");
    await settleSite();
    const html = await (await call("/undo-me")).text();
    expect(html).toContain("Published title");
    expect(html).not.toContain("Newer title");
    expect(await entry(id)).toMatchObject({ status: "published", title: "Newer title" });
  });

  it("undoes a move of a scheduled post with its time", async () => {
    const id = await draft("Waiting post");
    const due = new Date(Date.now() + 86_400_000).toISOString();
    await api(`/entries/${id}/publish`, { body: { version: (await entry(id)).version, scheduledFor: due } });
    expect((await move(id)).data.was).toBe("scheduled");
    expect((await restore(id, true)).data.status).toBe("scheduled");
    await settleSite();
    expect(await entry(id)).toMatchObject({ status: "scheduled", scheduled_for: due });
  });

  it("gives a restored entry the next free address when its own was taken", async () => {
    const id = await draft("Shared address");
    await move(id);
    await draft("Shared address");
    expect((await restore(id)).status).toBe(200);
    expect(await entry(id)).toMatchObject({ slug: "shared-address-2" });
  });

  it("restores notes, pages and projects too", async () => {
    for (const type of ["page", "project"] as const) {
      const id = await publishEntry(owner, type, `trash-${type}`);
      await move(id);
      expect((await trashed(type)).entries.map((row) => row.id)).toEqual([id]);
      expect((await restore(id)).data.status).toBe("draft");
    }
    const { data } = await api<{ id: string }>("/entries", { body: { type: "note" } });
    const { public_path } = await entry(data.id);
    await move(data.id);
    await restore(data.id);
    expect(await entry(data.id)).toMatchObject({ public_path });
  });

  it("keeps authors to their own entries", async () => {
    const others = await draft("Not the authors");
    await move(others);
    const own = await draft("The authors own", author);
    await move(own, author);
    expect((await trashed("post", author)).entries.map((row) => row.id)).toEqual([own]);
    expect((await restore(others, false, author)).status).toBe(403);
    expect((await api(`/entries/${others}/trash`, { method: "DELETE", cookie: author })).status).toBe(403);
    await api("/entries/trash?type=post", { method: "DELETE", cookie: author });
    expect((await trashed()).entries.map((row) => row.id)).toContain(others);
    expect((await trashed("post", author)).total).toBe(0);
  });

  it("deletes for good only what is in the trash, with its history and comments", async () => {
    const id = await draft("Deleted for good");
    expect((await api(`/entries/${id}/trash`, { method: "DELETE" })).status).toBe(404);
    await env.DB.prepare("INSERT INTO comments (id, entry_id, name, body, status, created_at, ip_hash) VALUES ('trash-comment', ?, 'Ana', 'Hello', 'approved', '2026-01-01', '')").bind(id).run();
    await move(id);
    expect((await api(`/entries/${id}/trash`, { method: "DELETE" })).status).toBe(200);
    for (const [table, column] of [["entries", "id"], ["entry_revisions", "entry_id"], ["entry_terms", "entry_id"], ["comments", "entry_id"]])
      expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).bind(id).first<{ n: number }>())?.n).toBe(0);
    expect((await restore(id)).status).toBe(404);
  });

  it("empties one kind of entry, and leaves what was moved there after the list was read", async () => {
    const early = await draft("Early one");
    const page = await publishEntry(owner, "page", "page-stays");
    await move(early);
    await move(page);
    const newest = (await trashed()).entries[0]!.deleted_at;
    const late = await draft("Late one");
    await env.DB.prepare("UPDATE entries SET deleted_at = ? WHERE id = ?").bind(new Date(Date.parse(newest) + 1000).toISOString(), late).run();
    await api(`/entries/trash?type=post&until=${encodeURIComponent(newest)}`, { method: "DELETE" });
    expect((await trashed()).entries.map((row) => row.id)).toEqual([late]);
    expect((await trashed("page")).entries.map((row) => row.id)).toContain(page);
  });

  it("deletes entries for good after 30 days", async () => {
    const [old, recent] = [await draft("Thirty one days"), await draft("Twenty nine days")];
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    await env.DB.batch([[old, 31], [recent, 29]].map(([id, days]) => env.DB.prepare("UPDATE entries SET deleted_at = ? WHERE id = ?").bind(daysAgo(Number(days)), id)));
    await purgeExpiredEntries(env.DB);
    const ids = (await trashed()).entries.map((row) => row.id);
    expect(ids).toContain(recent);
    expect(ids).not.toContain(old);
  });

  it("does not bring an entry back that was deleted for good, whatever Make live goes back to", async () => {
    const id = await publishEntry(owner, "post", "never-back");
    await settleSite();
    const live = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    await move(id);
    await api(`/entries/${id}/trash`, { method: "DELETE" });
    await settleSite();
    expect((await api(`/site-versions/${live!.id}/make-live`, { body: {} })).status).toBe(202);
    await settleSite();
    await settleEntries(env.DB);
    expect(await pageStatus("/never-back")).toBe(404);
  });
});
