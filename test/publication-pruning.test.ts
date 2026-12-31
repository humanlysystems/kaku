import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { LAST_ERASE_KEY } from "../src/db/site-state";
import { followMakeLiveStatements } from "../src/content/publish";
import { randomId } from "../src/lib/crypto";
import { holdPublishingStatement, RELEASE_HOLD_SQL } from "../src/publisher/holds";
import type { Publisher } from "../src/publisher/publisher";
import { buildInputKey, versionListKey } from "../src/publisher/version";
import { call, settleSite, signedInAs } from "./helpers";
import { plain } from "./body";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const publisher = () => env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));
const longAgo = () => new Date(Date.now() - 40 * 24 * 3600_000).toISOString();

/**
 * One Publisher run with nothing to build: it applies no operation and goes straight to clean-up.
 * An alarm already scheduled runs first; the run itself is called directly rather than through
 * wake(), whose alarm the runtime may fire on its own while the test moves on.
 */
async function cleanUp(): Promise<void> {
  await runDurableObjectAlarm(publisher());
  await runInDurableObject(publisher(), async (instance: Publisher) => {
    // The publish queue wakes the Publisher on its own time. A run it started holds the lease, and
    // alarm() then returns without cleaning anything, so that run finishes first.
    while (await instance.publishing()) await new Promise((resolve) => setTimeout(resolve, 5));
    await instance.alarm();
  });
}

async function save(cookie: string, id: string, body: Record<string, unknown>): Promise<number> {
  const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
  const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: entry.version, ...body } });
  expect(saved.status).toBe(200);
  return (await json<{ version: number }>(saved)).version;
}

async function publishSaved(cookie: string, id: string, body: Record<string, unknown>): Promise<string> {
  const version = await save(cookie, id, body);
  expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie, body: { version } })).status).toBe(200);
  await settleSite();
  return (await env.DB.prepare("SELECT published_publication_id AS id FROM entries WHERE id = ?").bind(id).first<{ id: string }>())!.id;
}

/**
 * Moves a publication's date back past the grace. Publications never change, so the trigger that
 * enforces that is lifted for this one statement and put back in the same batch.
 */
async function age(publicationId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DROP TRIGGER entry_publications_no_update"),
    env.DB.prepare("UPDATE entry_publications SET published_at = ? WHERE id = ?").bind(longAgo(), publicationId),
    env.DB.prepare("CREATE TRIGGER entry_publications_no_update BEFORE UPDATE ON entry_publications BEGIN SELECT RAISE(ABORT, 'publications never change'); END"),
  ]);
}

const publicationExists = async (id: string) => (await env.DB.prepare("SELECT 1 FROM entry_publications WHERE id = ?").bind(id).first()) !== null;

/** Inserts a publication nothing points at, published long enough ago to be past the grace. */
async function orphanPublication(entryId: string): Promise<string> {
  const id = randomId();
  await env.DB.prepare("INSERT INTO entry_publications (id, entry_id, data_json, published_by, published_at) VALUES (?, ?, '{}', 'test', ?)").bind(id, entryId, longAgo()).run();
  return id;
}

describe("letting go of site versions", () => {
  it("keeps the one a waiting Make live goes back to until the site shows it, and leaves no file of the others", async () => {
    const cookie = await signedInAs("prune-awaited@site.example", "owner");
    const liveVersion = async () => (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!.id;
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    await publishSaved(cookie, id, { title: "Awaited", slug: "awaited", body_json: plain("Before.") });
    const target = await liveVersion();
    await publishSaved(cookie, id, { body_json: plain("Between.") });
    const other = await liveVersion();
    await publishSaved(cookie, id, { body_json: plain("After.") });
    const filesOf = async (version: string) => (await Promise.all([versionListKey(version), buildInputKey(version)].map((key) => env.MEDIA.head(key)))).map((file) => file !== null);
    // An import holds the site's changes; the clean-up of its runs goes on.
    const importId = randomId();
    const now = new Date().toISOString();
    await env.DB.prepare("INSERT INTO imports (id, source, file_name, file_bytes, status, found_json, step, created_by, created_at, updated_at) VALUES (?, 'wordpress', 'export.xml', 1, 'running', '{}', 'publish', (SELECT created_by FROM entries WHERE id = ?), ?, ?)").bind(importId, id, now, now).run();
    await holdPublishingStatement(env.DB, importId).run();
    expect((await call(`/ctrl/api/site-versions/${target}/make-live`, { cookie, body: {} })).status).toBe(202);
    await env.DB.prepare("INSERT INTO site_state (key, value, updated_at) VALUES (?1, ?2, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(LAST_ERASE_KEY, new Date().toISOString()).run();
    // A run that stopped after the rows of a version were gone, and before a version was asked for.
    const stopped = randomId();
    await env.MEDIA.put(versionListKey(stopped), "{}");
    await runInDurableObject(publisher(), (_instance, state) => state.storage.kv.put("dropped-versions", [stopped, target]));
    // A font removed since, which only the awaited version draws.
    await env.DB.batch([
      env.DB.prepare("UPDATE site_versions SET fonts_json = '[\"font-awaited\"]' WHERE id = ?").bind(target),
      env.DB.prepare("INSERT INTO removed_fonts (id, styles_json, removed_at) VALUES ('font-awaited', '[]', ?)").bind(now),
    ]);
    await cleanUp();
    expect(await env.DB.prepare("SELECT 1 FROM removed_fonts WHERE id = 'font-awaited'").first()).not.toBeNull();
    expect([await filesOf(target), await filesOf(other), await filesOf(stopped)]).toEqual([[true, true], [false, false], [false, false]]);
    await env.DB.batch([env.DB.prepare("UPDATE imports SET status = 'done', step = 'finished' WHERE id = ?").bind(importId), env.DB.prepare(RELEASE_HOLD_SQL).bind(importId, importId)]);
    // More changes than one run applies: the first run takes the Make live in and leaves the build to the next.
    await env.DB.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 250) INSERT INTO site_ops (kind, idempotency_key, payload_json, created_at) SELECT 'rebuild', 'crowd-' || i, '{\"kind\":\"rebuild\"}', ? FROM n").bind(now).run();
    const waiting = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM site_ops WHERE kind = 'make_live' AND seq > (SELECT CAST(value_json AS INTEGER) FROM published_state WHERE key = 'applied_seq')").first<{ n: number }>())!.n;
    expect(await waiting()).toBe(1);
    await runInDurableObject(publisher(), (instance: Publisher) => instance.alarm());
    expect(await waiting()).toBe(0);
    expect(await liveVersion()).not.toBe(target);
    expect(await filesOf(target)).toEqual([true, true]);
    expect(await env.DB.prepare("SELECT 1 FROM removed_fonts WHERE id = 'font-awaited'").first()).not.toBeNull();
    await env.DB.prepare("DELETE FROM site_state WHERE key = ?").bind(LAST_ERASE_KEY).run();
    await settleSite();
    expect(await (await call("/awaited")).text()).toContain("Before.");
    // Asked for once the version is gone, it changes no entry.
    const gone = { sql: "EXISTS (SELECT 1 FROM site_versions WHERE id = ?)", binds: [other] };
    await env.DB.batch(followMakeLiveStatements(env.DB, [], gone));
    expect(await env.DB.prepare("SELECT status FROM entries WHERE id = ?").bind(id).first()).toEqual({ status: "published" });
  });
});

describe("a clean-up that stopped before the database was restored", () => {
  it("deletes nothing of a version the restore brought back", async () => {
    const cookie = await signedInAs("prune-restored@site.example", "owner");
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    await publishSaved(cookie, id, { title: "Restored", slug: "restored", body_json: plain("Before.") });
    const { id: back } = (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!;
    await publishSaved(cookie, id, { body_json: plain("After.") });
    await runInDurableObject(publisher(), (_instance, state) => state.storage.kv.put("dropped-versions", [back]));
    await cleanUp();
    expect(await env.DB.prepare("SELECT status FROM site_versions WHERE id = ?").bind(back).first()).toEqual({ status: "replaced" });
    expect(await env.MEDIA.head(versionListKey(back))).not.toBeNull();
    expect(await env.MEDIA.head(buildInputKey(back))).not.toBeNull();
  });
});

describe("a clean-up with more site versions to delete than one request takes", () => {
  it("goes on where it stopped instead of starting over", async () => {
    const ids = Array.from({ length: 501 }, (_, index) => `many-${index}`);
    await runInDurableObject(publisher(), async (instance: Publisher, state) => {
      while (await instance.publishing()) await new Promise((resolve) => setTimeout(resolve, 5));
      state.storage.kv.put("dropped-versions", ids);
      const own = instance as unknown as { env: Env };
      const real = own.env;
      const deleted: number[] = [];
      const files = new Proxy(real.MEDIA, {
        get: (bucket, name) => {
          if (name !== "delete") return (Reflect.get(bucket, name) as () => unknown).bind(bucket);
          return async (keys: string[]) => {
            deleted.push(keys.length);
            if (deleted.length > 1) throw new Error("out of requests");
          };
        },
      });
      own.env = { ...real, MEDIA: files };
      try {
        await instance.alarm().catch(() => undefined);
      } finally {
        own.env = real;
      }
      expect(deleted).toEqual([999, 504]);
      expect(state.storage.kv.get("dropped-versions")).toEqual(ids.slice(333));
      state.storage.kv.delete("dropped-versions");
    });
  });
});

describe("what a site version is drawn with", () => {
  it("stays as long as its row does, also for one that grew too old during the clean-up", async () => {
    const cookie = await signedInAs("prune-aged@site.example", "owner");
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    await publishSaved(cookie, id, { title: "Aged", slug: "aged", body_json: plain("Before.") });
    const { id: aged } = (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!;
    await publishSaved(cookie, id, { body_json: plain("After.") });
    await env.DB.batch([
      env.DB.prepare("UPDATE site_versions SET started_at = '2020-01-01T00:00:00.000Z', fonts_json = '[\"font-aged\"]' WHERE id = ?").bind(aged),
      env.DB.prepare("INSERT INTO site_state (key, value, updated_at) VALUES (?1, '2021-01-01T00:00:00.000Z', '2021-01-01T00:00:00.000Z') ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(LAST_ERASE_KEY),
      env.DB.prepare("INSERT INTO removed_fonts (id, styles_json, removed_at) VALUES ('font-aged', '[]', '2020-01-01T00:00:00.000Z')"),
    ]);
    // It crosses the line only after the versions to let go of were read.
    await runInDurableObject(publisher(), async (instance: Publisher) => {
      while (await instance.publishing()) await new Promise((resolve) => setTimeout(resolve, 5));
      const read = instance as unknown as { outdatedVersions?: () => Promise<string[]> };
      read.outdatedVersions = async () => [];
      try {
        await instance.alarm();
      } finally {
        delete read.outdatedVersions;
      }
    });
    expect(await env.DB.prepare("SELECT 1 FROM site_versions WHERE id = ?").bind(aged).first()).not.toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM removed_fonts WHERE id = 'font-aged'").first()).not.toBeNull();
    await cleanUp();
    expect(await env.DB.prepare("SELECT 1 FROM site_versions WHERE id = ?").bind(aged).first()).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM removed_fonts WHERE id = 'font-aged'").first()).toBeNull();
    await env.DB.prepare("DELETE FROM site_state WHERE key = ?").bind(LAST_ERASE_KEY).run();
  });
});

describe("publication pruning", () => {
  it("records each site version's publications when it is built, and fills them for older versions", async () => {
    const cookie = await signedInAs("prune-record@site.example", "owner");
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const first = await publishSaved(cookie, id, { title: "Recorded", slug: "recorded", body_json: plain("One.") });
    const firstVersion = (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!.id;
    expect(await env.DB.prepare("SELECT publications_recorded AS r FROM site_versions WHERE id = ?").bind(firstVersion).first<{ r: number }>()).toEqual({ r: 1 });
    expect(await env.DB.prepare("SELECT 1 FROM site_version_publications WHERE version_id = ? AND publication_id = ?").bind(firstVersion, first).first()).not.toBeNull();

    const second = await publishSaved(cookie, id, { title: "Recorded again", body_json: plain("Two.") });
    expect(second).not.toBe(first);

    // The first site version is kept (Make live can bring it back), so its publication stays even
    // past the grace. A version built before the record existed is filled from its build input first.
    await age(first);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM site_version_publications WHERE version_id = ?").bind(firstVersion),
      env.DB.prepare("UPDATE site_versions SET publications_recorded = 0 WHERE id = ?").bind(firstVersion),
    ]);
    await cleanUp();
    expect(await publicationExists(first)).toBe(true);
    expect(await env.DB.prepare("SELECT publications_recorded AS r FROM site_versions WHERE id = ?").bind(firstVersion).first<{ r: number }>()).toEqual({ r: 1 });
    expect(await env.DB.prepare("SELECT 1 FROM site_version_publications WHERE version_id = ? AND publication_id = ?").bind(firstVersion, first).first()).not.toBeNull();
  });

  it("keeps publications within the grace, scheduled ones and ones the published state names", async () => {
    const cookie = await signedInAs("prune-keep@site.example", "owner");
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const recent = randomId();
    await env.DB.prepare("INSERT INTO entry_publications (id, entry_id, data_json, published_by, published_at) VALUES (?, ?, '{}', 'test', ?)").bind(recent, id, new Date().toISOString()).run();
    const waiting = await orphanPublication(id);
    await env.DB.prepare("INSERT INTO published_state (key, value_json, op_seq) VALUES (?, ?, 0)").bind(`schedule:${randomId()}`, JSON.stringify({ revision: 1, publicationId: waiting })).run();
    const pointed = await orphanPublication(id);
    await env.DB.prepare("UPDATE entries SET scheduled_publication_id = ? WHERE id = ?").bind(pointed, id).run();
    const orphan = await orphanPublication(id);

    await cleanUp();
    expect(await publicationExists(recent)).toBe(true);
    expect(await publicationExists(waiting)).toBe(true);
    expect(await publicationExists(pointed)).toBe(true);
    expect(await publicationExists(orphan)).toBe(false);
    await env.DB.prepare("UPDATE entries SET scheduled_publication_id = NULL WHERE id = ?").bind(id).run();
  });

  it("lets go of an address whose publication went first, once the site answers it no more", async () => {
    const cookie = await signedInAs("prune-hold@site.example", "owner");
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    await publishSaved(cookie, id, { title: "Stays up", slug: "stays-up", body_json: plain("One.") });
    const held = async (path: string) => (await env.DB.prepare("SELECT (SELECT COUNT(*) FROM path_holds WHERE path = ?1) AS holds, (SELECT COUNT(*) FROM path_owners WHERE path = ?1) AS owners").bind(path).first())!;
    // The entry itself lives on: only an address it left is let go.
    await env.DB.batch([
      env.DB.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES ('/left-held', 'exact', 'entry', ?)").bind(id),
      env.DB.prepare("INSERT INTO path_holds (path, holder_kind, holder_id) VALUES ('/left-held', 'publication', 'pruned-before')"),
      env.DB.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES ('/left-owned', 'exact', 'entry', ?)").bind(id),
      env.DB.prepare("INSERT INTO published_state (key, value_json, op_seq) VALUES ('redirect:/left-owned', ?, 0)").bind(JSON.stringify(id)),
      env.DB.prepare("INSERT INTO published_state (key, value_json, op_seq) VALUES ('redirect:/left-held', ?, 0)").bind(JSON.stringify(id)),
    ]);
    await cleanUp();
    expect(await held("/left-held")).toEqual({ holds: 1, owners: 1 });
    // An owner no hold is left for, as earlier releases could leave behind.
    expect(await held("/left-owned")).toEqual({ holds: 0, owners: 1 });
    await env.DB.prepare("DELETE FROM published_state WHERE key = 'redirect:/left-owned'").run();
    await cleanUp();
    expect(await held("/left-owned")).toEqual({ holds: 0, owners: 0 });
    // A kept site version still answers it: Make live can bring that back, and the address with it.
    const { id: live } = (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!;
    const stored = await (await env.MEDIA.get(versionListKey(live)))!.text();
    const { notFound } = JSON.parse(stored) as { notFound: object };
    await env.DB.prepare("DELETE FROM published_state WHERE key = 'redirect:/left-held'").run();
    await env.MEDIA.put(versionListKey(live), JSON.stringify({ id: live, paths: {}, redirects: { "/left-held": { to: "/", code: 301 } }, notFound }));
    await cleanUp();
    expect(await held("/left-held")).toEqual({ holds: 1, owners: 1 });
    await env.MEDIA.put(versionListKey(live), stored);
    // Kept versions are read again for it once a day, with the sweep of stored objects.
    await runInDurableObject(publisher(), (_, state) => void state.storage.kv.delete("objects-swept-at"));
    await cleanUp();
    expect(await held("/left-held")).toEqual({ holds: 0, owners: 0 });
    const { path } = (await env.DB.prepare("SELECT public_path AS path FROM entries WHERE id = ?").bind(id).first<{ path: string }>())!;
    expect(await held(path)).toEqual({ holds: 2, owners: 1 });
  });

  it("keeps an old address that Make live brings back for an entry that was off the site", async () => {
    const cookie = await signedInAs("prune-dormant@site.example", "owner");
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    await publishSaved(cookie, id, { title: "Dormant", slug: "dormant-now", body_json: plain("One.") });
    const { id: live } = (await env.DB.prepare("SELECT COALESCE(content_id,id) AS id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!;
    // The version's list does not answer the address, as its entry was not on the site; its stored input still has it.
    const stored = (await (await env.MEDIA.get(buildInputKey(live)))!.json()) as { redirects: object[] };
    await env.MEDIA.put(buildInputKey(live), JSON.stringify({ ...stored, redirects: [...stored.redirects, { from: "/dormant-then", entryId: "off-the-site" }] }));
    await env.DB.batch(["/dormant-then", "/dormant-never"].map((path) => env.DB.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES (?, 'exact', 'entry', ?)").bind(path, id)));
    const left = async () => (await env.DB.prepare("SELECT path FROM path_owners WHERE path LIKE '/dormant-%' ORDER BY path").all<{ path: string }>()).results.map((row) => row.path);
    // More versions than one run reads: until each was read once, no address is let go.
    await env.DB.prepare(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 201) INSERT INTO site_versions (id, generation, list_key, build_input_key, applied_seq, status, started_at, publications_recorded) SELECT 'dormant-' || i, 0, '', '', 0, 'replaced', ?, 1 FROM n",
    )
      .bind(new Date().toISOString())
      .run();
    await runInDurableObject(publisher(), async (instance: Publisher, state) => {
      while (await instance.publishing()) await new Promise((resolve) => setTimeout(resolve, 5));
      for (const [key] of state.storage.kv.list({ prefix: "silent-addresses:" })) state.storage.kv.delete(key);
      await instance.alarm();
    });
    expect(await left()).toEqual(["/dormant-never", "/dormant-now", "/dormant-then"]);
    await cleanUp();
    expect(await left()).toEqual(["/dormant-now", "/dormant-then"]);
    await env.DB.prepare("DELETE FROM site_versions WHERE id LIKE 'dormant-%'").run();
  });

  it("prunes a publication no kept site version uses, with its media references, so its media can go to the trash", async () => {
    const cookie = await signedInAs("prune-media@site.example", "owner");
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 10, 0, 0, 0, 10]);
    const media = (await json<{ media: { id: string } }>(await call("/ctrl/api/media?filename=cover.png&place=library", { raw: png, cookie }))).media;
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const withCover = await publishSaved(cookie, id, { title: "Covered", slug: "covered", body_json: plain("One."), cover_media_id: media.id });
    expect(await env.DB.prepare("SELECT 1 FROM media_refs WHERE ref_kind = 'publication' AND ref_id = ?").bind(withCover).first()).not.toBeNull();
    const withoutCover = await publishSaved(cookie, id, { cover_media_id: null, body_json: plain("Two.") });

    // The first publication's site version still holds it, so the file stays in use.
    await age(withCover);
    await cleanUp();
    expect(await publicationExists(withCover)).toBe(true);
    expect((await call(`/ctrl/api/media/${media.id}`, { method: "DELETE", cookie })).status).toBe(409);

    // An erase drops every site version but the live one; then nothing needs the first publication.
    await env.DB.prepare("INSERT INTO site_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(LAST_ERASE_KEY, new Date().toISOString(), new Date().toISOString()).run();
    await cleanUp();
    expect(await publicationExists(withCover)).toBe(false);
    expect(await publicationExists(withoutCover)).toBe(true);
    expect(await env.DB.prepare("SELECT 1 FROM media_refs WHERE ref_kind = 'publication' AND ref_id = ?").bind(withCover).first()).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM path_holds WHERE holder_kind = 'publication' AND holder_id = ?").bind(withCover).first()).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM path_holds WHERE holder_kind = 'publication' AND holder_id = ?").bind(withoutCover).first()).not.toBeNull();
    expect((await call("/covered")).status).toBe(200);
    expect((await call(`/ctrl/api/media/${media.id}`, { method: "DELETE", cookie })).status).toBe(200);
  });

  it("ignores a site version left building, and drops the publication rows of failed versions", async () => {
    const cookie = await signedInAs("prune-abandoned@site.example", "owner");
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const abandonedPublication = await orphanPublication(id);
    const abandoned = randomId();
    const failed = randomId();
    const recentBuild = randomId();
    const recentPublication = await orphanPublication(id);
    const version = (versionId: string, status: string, startedAt: string) =>
      env.DB.prepare("INSERT INTO site_versions (id, generation, list_key, build_input_key, applied_seq, status, started_at, publications_recorded) VALUES (?, 0, ?, ?, 0, ?, ?, 1)").bind(versionId, `x/${versionId}`, `y/${versionId}`, status, startedAt);
    await env.DB.batch([
      version(abandoned, "building", longAgo()),
      version(failed, "failed", longAgo()),
      version(recentBuild, "building", new Date().toISOString()),
      env.DB.prepare("INSERT INTO site_version_publications (version_id, publication_id) VALUES (?, ?), (?, ?), (?, ?)").bind(abandoned, abandonedPublication, failed, abandonedPublication, recentBuild, recentPublication),
    ]);

    await cleanUp();
    expect(await env.DB.prepare("SELECT status FROM site_versions WHERE id = ?").bind(abandoned).first<{ status: string }>()).toEqual({ status: "failed" });
    expect(await publicationExists(abandonedPublication)).toBe(false);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM site_version_publications WHERE version_id IN (?, ?)").bind(abandoned, failed).first<{ n: number }>())?.n).toBe(0);
    // A build still within its lease may yet go live, so what it was built from stays.
    expect(await env.DB.prepare("SELECT status FROM site_versions WHERE id = ?").bind(recentBuild).first<{ status: string }>()).toEqual({ status: "building" });
    expect(await publicationExists(recentPublication)).toBe(true);
    await env.DB.prepare("UPDATE site_versions SET status = 'failed' WHERE id = ?").bind(recentBuild).run();
  });

  it("releases an address when its last publication hold is pruned, but keeps one the site answers as a redirect", async () => {
    const cookie = await signedInAs("prune-owner@site.example", "owner");
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const held = async (path: string) => {
      const publication = await orphanPublication(id);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES (?, 'exact', 'entry', ?)").bind(path, id),
        env.DB.prepare("INSERT INTO path_holds (path, holder_kind, holder_id) VALUES (?, 'publication', ?)").bind(path, publication),
      ]);
      return publication;
    };
    const owner = async (path: string) => env.DB.prepare("SELECT owner_id FROM path_owners WHERE path = ?").bind(path).first<{ owner_id: string }>();
    const released = await held("/released-address");
    const redirected = await held("/redirected-address");
    await env.DB.prepare("INSERT INTO published_state (key, value_json, op_seq) VALUES ('redirect:/redirected-address', ?, 0)").bind(JSON.stringify(id)).run();
    const stillWorking = await held("/working-address");
    await env.DB.prepare("INSERT INTO path_holds (path, holder_kind, holder_id) VALUES ('/working-address', 'working', ?)").bind(id).run();

    await cleanUp();
    for (const publication of [released, redirected, stillWorking]) expect(await publicationExists(publication)).toBe(false);
    expect(await owner("/released-address")).toBeNull();
    expect(await owner("/redirected-address")).toEqual({ owner_id: id });
    expect(await owner("/working-address")).toEqual({ owner_id: id });
    await env.DB.prepare("DELETE FROM published_state WHERE key = 'redirect:/redirected-address'").run();
  });
});
