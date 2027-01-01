import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { MIGRATIONS } from "../.build/schema";
import { ensureSchema } from "../src/schema";

it("upgrades an open 1.3 playground without replacing its data or extending its session", async () => {
  const copy = env.COPIES.getByName("upgrade-1.3");
  await runInDurableObject(copy, (_, { storage }) => {
    const { sql, kv } = storage;
    sql.exec(MIGRATIONS.filter(step => step.version <= 33).map(step => step.sql).join("\n"));
    sql.exec("INSERT INTO site_state(key,value,updated_at) VALUES('existing','kept','now')");
    const end = Date.now() + 60000;
    kv.put("endsAt", end);
    ensureSchema(storage);
    ensureSchema(storage);
    expect(sql.exec("SELECT value FROM site_state WHERE key='existing'").one().value).toBe("kept");
    expect(sql.exec("SELECT content_id, secondary_pending FROM site_versions").toArray()).toEqual([]);
    expect(sql.exec("SELECT revision FROM reader_head").toArray()).toEqual([]);
    expect(kv.get("endsAt")).toBe(end);
  });
});
