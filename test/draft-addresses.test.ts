// An entry gets a placeholder address made from its own id. Only that one is a placeholder: an address a person
// typed that happens to start the same way is theirs.

import { beforeAll, describe, expect, it } from "vitest";
import { placeholderSlug } from "../src/lib/paths";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

let cookie = "";
beforeAll(async () => {
  cookie = await signedInAs("draft-addresses@example.com", "owner");
});

const newEntry = async (type: string) => {
  const { id } = (await (await call("/ctrl/api/entries", { cookie, body: { type } })).json()) as { id: string };
  return ((await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { id: string; slug: string; version: number } }).entry;
};

describe("addresses that start with draft-", () => {
  for (const [type, slug] of [["post", "draft-notes"], ["page", "draft-2027"], ["post", "draft-0a1b2c3d"], ["project", "draft-table"]] as const) {
    it(`publishes a ${type} at /${slug}`, async () => {
      await publishEntry(cookie, type, slug, type === "project" ? { fields: { line: "", group: "", status: "active", ownPage: true, iconMediaId: null, links: [] } } : {});
      await settleSite();
      expect((await call(`/${slug}`)).status).toBe(200);
    });
  }

  it("asks for an address while the entry has its placeholder", async () => {
    const entry = await newEntry("post");
    expect(entry.slug).toBe(placeholderSlug(entry.id));
    const { version } = (await (await call(`/ctrl/api/entries/${entry.id}`, { method: "PUT", cookie, body: { version: entry.version, title: "No address yet" } })).json()) as { version: number };
    const refused = await call(`/ctrl/api/entries/${entry.id}/publish`, { cookie, body: { version } });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ field: "slug" });
  });
});
