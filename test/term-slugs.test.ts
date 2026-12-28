// Tags and categories whose names an address cannot spell keep their own name and get their own page.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createDraft, entryLabels, getEntry, saveWorkingCopy } from "../src/content/entries";
import { losesItsName, termSlug } from "../src/lib/term-slugs";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

const NOBODY = { userId: "u", ipPrefix: "", userAgent: "test", action: "entry_saved" } as const;

async function saveLabels(tags: string[], category: string | null = null): Promise<{ tags: string[]; category: string | null }> {
  const id = await createDraft(env.DB, "post", "u", null);
  const entry = (await getEntry(env.DB, id))!;
  expect((await saveWorkingCopy(env.DB, entry, entry, { tags, category }, entry.version, NOBODY)).ok).toBe(true);
  return entryLabels(env.DB, id);
}

const slugOf = (name: string) => env.DB.prepare("SELECT slug FROM terms WHERE kind = 'tag' AND name = ?").bind(name).first<string>("slug");

describe("term slugs", () => {
  it("leaves names an address can spell as they are", () => {
    for (const [name, slug] of [["Slow travel", "slow-travel"], ["Café", "cafe"], ["Food & drink", "food-drink"], ["#walking", "walking"], ["Travel ✈️", "travel"], ["Untitled", "untitled"]] as const) {
      expect(losesItsName(name), name).toBe(false);
      expect(termSlug("tag", name, new Map())).toBe(slug);
    }
  });

  it("gives every other name a slug of its own, the same one however it is typed", () => {
    const names = ["旅行", "料理", "Путешествия", "Москва", "سفر", "பயணம்", "C++", "C#", "旅行 2024", "🎉", "Łódź"];
    const slugs = names.map((name) => termSlug("tag", name, new Map()));
    expect(new Set([...slugs, "c", "2024", "untitled"]).size).toBe(names.length + 3);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*-[a-z0-9]{7}$/);
    expect(termSlug("tag", "c++", new Map())).toBe(termSlug("tag", " C++ ", new Map()));
    expect(termSlug("tag", `${"a".repeat(59)}界`, new Map()).length).toBeLessThanOrEqual(60);
  });

  it("saves each post with the tags and category it was given", async () => {
    for (const name of ["旅行", "料理", "Путешествия", "C++", "C#", "C"]) expect(await saveLabels([name], name)).toEqual({ tags: [name], category: name });
    expect((await saveLabels(["日本", "東京", "大阪"])).tags.sort()).toEqual(["日本", "東京", "大阪"].sort());
  });

  it("keeps the address of a tag stored before codes, and never gives it to another name", async () => {
    await env.DB.prepare("INSERT INTO terms (id, kind, slug, name) VALUES ('held-tag', 'tag', 'f', 'F#')").run();
    expect((await saveLabels(["F#"])).tags).toEqual(["F#"]);
    expect((await saveLabels(["F"])).tags).toEqual(["F"]);
    expect(await slugOf("F#")).toBe("f");
    expect(await slugOf("F")).toMatch(/^f-[a-z0-9]{7}$/);
  });

  it("gives each such tag a page that lists only its own posts", { timeout: 30_000 }, async () => {
    await env.DB.prepare("INSERT INTO terms (id, kind, slug, name) VALUES ('held-page', 'tag', 'g', 'G+')").run();
    const owner = await signedInAs("term-slugs@site.example", "owner");
    await publishEntry(owner, "post", "tag-spring", { tags: ["春"] });
    await publishEntry(owner, "post", "tag-autumn", { tags: ["秋"] });
    await publishEntry(owner, "post", "tag-held", { tags: ["G+"] });
    await settleSite();
    const spring = await (await call(`/tag/${await slugOf("春")}`)).text();
    expect(spring).toContain("Title tag-spring");
    expect(spring).not.toContain("Title tag-autumn");
    expect(await (await call(`/tag/${await slugOf("秋")}`)).text()).toContain("Title tag-autumn");
    expect(await (await call("/tag-spring")).text()).toContain(`href="/tag/${await slugOf("春")}"`);
    expect(await (await call("/tag/g")).text()).toContain("Title tag-held");
  });
});
