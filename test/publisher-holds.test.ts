// The import hold on the Publisher: it runs out after HOLD_LIMIT_MINUTES, and once released, an
// import with more operations than one Publisher run applies still goes live in a single build, with
// any operations recorded meanwhile, however many runs that takes.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { randomId } from "../src/lib/crypto";
import { APPLIED_GROUPS_SQL, GROUP_IN_PROGRESS_SQL, HELD_FROM_SQL, HOLD_LIMIT_MINUTES, holdPublishingStatement, RELEASE_HOLD_SQL } from "../src/publisher/holds";
import { recordOp } from "../src/publisher/ops";
import { settleSite, signedInAs } from "./helpers";

const NO_HOLD = 9007199254740991;

/** A running import placed straight in the table: the hold test needs only its row, not its file. */
async function runningImport(email: string): Promise<string> {
  await signedInAs(email, "owner");
  const owner = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!.id;
  const id = randomId();
  const now = new Date().toISOString();
  await env.DB.prepare("INSERT INTO imports (id, source, file_name, file_bytes, status, found_json, step, created_by, created_at, updated_at) VALUES (?, 'wordpress', 'export.xml', 1, 'running', '{}', 'publish', ?, ?, ?)").bind(id, owner, now, now).run();
  return id;
}

const heldFrom = async (): Promise<number> => Number(await env.DB.prepare(`SELECT ${HELD_FROM_SQL} AS held`).first("held"));

const endImport = (id: string) =>
  env.DB.batch([env.DB.prepare("UPDATE imports SET status = 'done', step = 'finished' WHERE id = ?").bind(id), env.DB.prepare(RELEASE_HOLD_SQL).bind(id, id)]);

/**
 * Drives the Publisher until no publish job waits. A group larger than one run needs a second run that
 * the first schedules a second later; settleSite's rounds can finish before that alarm is due.
 */
async function settleAll(): Promise<void> {
  for (let pass = 0; pass < 20; pass++) {
    await settleSite();
    const open = Number(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status IN ('waiting', 'building')").first("n"));
    if (open === 0) return;
  }
}

const groupInProgress = async (applied: number): Promise<boolean> => (await env.DB.prepare(GROUP_IN_PROGRESS_SQL).bind(applied, applied).first()) !== null;

describe("the import hold", () => {
  it("stops counting once it is older than the limit, so a stuck import cannot block publishing", async () => {
    const id = await runningImport("holds-stuck@example.com");
    await holdPublishingStatement(env.DB, id).run();
    expect(await heldFrom()).toBeLessThan(NO_HOLD);
    const tooOld = new Date(Date.now() - (HOLD_LIMIT_MINUTES + 1) * 60_000).toISOString();
    await env.DB.prepare("UPDATE publish_holds SET created_at = ? WHERE import_id = ?").bind(tooOld, id).run();
    // An hour-long import that is still advancing stays in one release.
    expect(await heldFrom()).toBeLessThan(NO_HOLD);
    await env.DB.prepare("UPDATE imports SET updated_at = ? WHERE id = ?").bind(tooOld, id).run();
    expect(await heldFrom()).toBe(NO_HOLD);
    await endImport(id);
  });

  it("goes live in one build after release, even with more operations than one run applies", { timeout: 60_000 }, async () => {
    await settleSite();
    const id = await runningImport("holds-large@example.com");
    await holdPublishingStatement(env.DB, id).run();
    const fromSeq = Number(await env.DB.prepare("SELECT from_seq FROM publish_holds WHERE import_id = ?").bind(id).first("from_seq"));
    const recorded = Array.from({ length: 230 }, (_, index) => recordOp(env.DB, { kind: "redirect", from: `/held-${index}`, to: "/" }, `holds-test:${id}:${index}`, null));
    await env.DB.batch(recorded.flatMap((op) => op.statements));
    const lastSeq = Number(await env.DB.prepare("SELECT MAX(seq) AS seq FROM site_ops").first("seq"));
    expect(lastSeq - fromSeq).toBeGreaterThanOrEqual(229);
    // Held: nothing of the import is applied.
    await settleSite();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM site_versions WHERE applied_seq >= ?").bind(fromSeq).first("n")).toBe(0);
    await endImport(id);
    await settleAll();
    const versions = await env.DB.prepare("SELECT applied_seq FROM site_versions WHERE applied_seq >= ? AND status != 'failed'").bind(fromSeq).all<{ applied_seq: number }>();
    expect(versions.results.map((row) => row.applied_seq)).toEqual([lastSeq]);
    // Once the whole group is applied its row goes.
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_holds WHERE import_id = ?").bind(id).first("n")).toBe(0);
  });

  it("keeps a released group whole, with operations recorded meanwhile, until its last one is applied", async () => {
    const id = await runningImport("holds-group@example.com");
    await holdPublishingStatement(env.DB, id).run();
    const fromSeq = Number(await env.DB.prepare("SELECT from_seq FROM publish_holds WHERE import_id = ?").bind(id).first("from_seq"));
    const ops = [recordOp(env.DB, { kind: "redirect", from: "/group-a", to: "/" }, `holds-group:${id}:a`, null), recordOp(env.DB, { kind: "redirect", from: "/someone-else", to: "/" }, `holds-group:${id}:other`, null), recordOp(env.DB, { kind: "redirect", from: "/group-b", to: "/" }, `holds-group:${id}:b`, null)];
    await env.DB.batch(ops.flatMap((op) => op.statements));
    await endImport(id);
    const through = Number(await env.DB.prepare("SELECT released_through FROM publish_holds WHERE import_id = ?").bind(id).first("released_through"));
    expect(through).toBe(fromSeq + 2);
    // Before the group starts nothing is held back; in its middle the Publisher builds nothing.
    expect(await groupInProgress(fromSeq - 1)).toBe(false);
    expect(await groupInProgress(fromSeq)).toBe(true);
    expect(await groupInProgress(fromSeq + 1)).toBe(true);
    expect(await groupInProgress(through)).toBe(false);
    await env.DB.prepare(APPLIED_GROUPS_SQL).bind(through).run();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_holds WHERE import_id = ?").bind(id).first("n")).toBe(0);
    await settleSite();
  });

  it("makes a Try again run's hold one group with the released one it finds, with a fresh time limit", async () => {
    const id = await runningImport("holds-retry@example.com");
    await holdPublishingStatement(env.DB, id).run();
    const fromSeq = Number(await env.DB.prepare("SELECT from_seq FROM publish_holds WHERE import_id = ?").bind(id).first("from_seq"));
    await endImport(id);
    const stale = new Date(Date.now() - (HOLD_LIMIT_MINUTES + 5) * 60_000).toISOString();
    await env.DB.prepare("UPDATE publish_holds SET created_at = ? WHERE import_id = ?").bind(stale, id).run();
    await env.DB.prepare("UPDATE imports SET status = 'running', step = 'images' WHERE id = ?").bind(id).run();
    await holdPublishingStatement(env.DB, id).run();
    const row = await env.DB.prepare("SELECT from_seq, created_at, released_through FROM publish_holds WHERE import_id = ?").bind(id).first<{ from_seq: number; created_at: string; released_through: number | null }>();
    expect(row).toMatchObject({ from_seq: fromSeq, released_through: null });
    expect(row!.created_at > stale).toBe(true);
    expect(await heldFrom()).toBe(fromSeq);
    // Partly applied when the retry held it again: the Publisher builds nothing until the retry is released.
    expect(await groupInProgress(fromSeq)).toBe(true);
    await endImport(id);
    await settleSite();
  });

  it("builds nothing in the middle of a released group past the run ceiling, then cleans it up", { timeout: 180_000 }, async () => {
    await settleSite();
    const id = await runningImport("holds-ceiling@example.com");
    await holdPublishingStatement(env.DB, id).run();
    const fromSeq = Number(await env.DB.prepare("SELECT from_seq FROM publish_holds WHERE import_id = ?").bind(id).first("from_seq"));
    // More than MAX_SHORT_RUNS_BEFORE_BUILD (20) runs of OPS_PER_RUN (200) operations.
    for (let start = 0; start < 4300; start += 500) {
      const recorded = Array.from({ length: Math.min(500, 4300 - start) }, (_, index) => recordOp(env.DB, { kind: "redirect", from: `/ceiling-${start + index}`, to: "/" }, `holds-ceiling:${id}:${start + index}`, null));
      await env.DB.batch(recorded.flatMap((op) => op.statements));
    }
    const lastSeq = Number(await env.DB.prepare("SELECT MAX(seq) AS seq FROM site_ops").first("seq"));
    await endImport(id);
    await settleAll();
    const versions = await env.DB.prepare("SELECT applied_seq FROM site_versions WHERE applied_seq >= ? AND status != 'failed'").bind(fromSeq).all<{ applied_seq: number }>();
    expect(versions.results.map((version) => version.applied_seq)).toEqual([lastSeq]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_holds WHERE import_id = ?").bind(id).first("n")).toBe(0);
  });
});
