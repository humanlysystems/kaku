// Opening New and leaving again: nothing was written, so nothing shows in the admin and nothing stays.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { runCron } from "../src/cron";
import { call, signedInAs } from "./helpers";

type Type = "post" | "page" | "project";
interface List {
  entries: { id: string }[];
  total: number;
  counts: Record<string, number>;
}

let owner: string;
beforeAll(async () => {
  owner = await signedInAs("unused-drafts@site.example", "owner");
});

const read = async <T>(path: string) => (await (await call(`/ctrl/api${path}`, { cookie: owner })).json()) as T;
const open = async (type: Type) => ((await (await call("/ctrl/api/entries", { body: { type }, cookie: owner })).json()) as { id: string }).id;
const list = (type: Type) => read<List>(`/entries?type=${type}&perPage=100`);
const save = (id: string, body: object) => call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie: owner, body: { version: 1, ...body } });
const age = (id: string, days: number) => env.DB.prepare("UPDATE entries SET created_at = ?, updated_at = ?1 WHERE id = ?2").bind(new Date(Date.now() - days * 86_400_000).toISOString(), id).run();
const exists = async (id: string) => (await env.DB.prepare("SELECT 1 FROM entries WHERE id = ?").bind(id).first()) !== null;

describe("an entry that was opened and never saved", () => {
  it("is in no list or count until its first save", async () => {
    for (const type of ["post", "page", "project"] as const) {
      const before = await list(type);
      const id = await open(type);
      const during = await list(type);
      expect([during.total, during.counts.all, during.counts.draft ?? 0], type).toEqual([before.total, before.counts.all, before.counts.draft ?? 0]);
      expect(during.entries.map((entry) => entry.id), type).not.toContain(id);
      // The editor that has it open still gets it.
      expect((await call(`/ctrl/api/entries/${id}`, { cookie: owner })).status, type).toBe(200);
      expect((await save(id, { title: `First words ${type}` })).status, type).toBe(200);
      const after = await list(type);
      expect([after.total, after.counts.draft], type).toEqual([before.total + 1, (before.counts.draft ?? 0) + 1]);
    }
  });

  it("is not among the dashboard's drafts to finish", async () => {
    const drafts = async () => (await read<{ drafts: { id: string }[] }>("/dashboard")).drafts.map((draft) => draft.id);
    const id = await open("post");
    expect(await drafts()).not.toContain(id);
    await save(id, { title: "Now a draft" });
    expect(await drafts()).toContain(id);
  });

  it("does not get in the way of a new project order", async () => {
    const [first, second] = [await open("project"), await open("project")];
    await save(first, { title: "Order one" });
    await save(second, { title: "Order two" });
    await open("project");
    const was = (await list("project")).entries.map((entry) => entry.id);
    const reordered = await call("/ctrl/api/entries/order", { method: "PUT", cookie: owner, body: { ids: [...was].reverse(), was } });
    expect(reordered.status).toBe(200);
    expect((await list("project")).entries.map((entry) => entry.id)).toEqual([...was].reverse());
  });

  it("is deleted with its address after 7 days, and a saved one never is", async () => {
    const [unused, fresh, saved] = [await open("post"), await open("post"), await open("post")];
    // The address is still the first one: a title alone does not give a post another.
    await save(saved, { title: "Kept" });
    const { path } = (await env.DB.prepare("SELECT public_path AS path FROM entries WHERE id = ?").bind(unused).first<{ path: string }>())!;
    await age(unused, 8);
    await age(saved, 8);
    await runCron(env, Date.now());
    expect([await exists(unused), await exists(fresh), await exists(saved)]).toEqual([false, true, true]);
    const left = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM path_owners WHERE path = ?1) + (SELECT COUNT(*) FROM path_holds WHERE path = ?1) AS n").bind(path).first("n");
    expect(left).toBe(0);
  });
});
