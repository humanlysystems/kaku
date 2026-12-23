import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { LAST_ERASE_KEY } from "../src/db/site-state";
import { randomId } from "../src/lib/crypto";
import type { Publisher } from "../src/publisher/publisher";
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
