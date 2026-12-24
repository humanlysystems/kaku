// The import hold on the Publisher: it runs out after HOLD_LIMIT_MINUTES, and once released, an
// import with more operations than one Publisher run applies still goes live in a single build.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { randomId } from "../src/lib/crypto";
import { HELD_FROM_SQL, HOLD_LIMIT_MINUTES, holdPublishingStatement } from "../src/publisher/holds";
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
  env.DB.batch([env.DB.prepare("UPDATE imports SET status = 'done', step = 'finished' WHERE id = ?").bind(id), env.DB.prepare("DELETE FROM publish_holds WHERE import_id = ?").bind(id)]);

describe("the import hold", () => {
  it("stops counting once it is older than the limit, so a stuck import cannot block publishing", async () => {
    const id = await runningImport("holds-stuck@example.com");
    await holdPublishingStatement(env.DB, id).run();
    expect(await heldFrom()).toBeLessThan(NO_HOLD);
    const tooOld = new Date(Date.now() - (HOLD_LIMIT_MINUTES + 1) * 60_000).toISOString();
    await env.DB.prepare("UPDATE publish_holds SET created_at = ? WHERE import_id = ?").bind(tooOld, id).run();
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
    await settleSite();
    const versions = await env.DB.prepare("SELECT applied_seq FROM site_versions WHERE applied_seq >= ? AND status != 'failed'").bind(fromSeq).all<{ applied_seq: number }>();
    expect(versions.results.map((row) => row.applied_seq)).toEqual([lastSeq]);
  });
});
