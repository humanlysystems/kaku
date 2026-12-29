// The Publisher Durable Object: one per site, it applies site_ops in number order, builds site
// versions one at a time, switches the live pointer and cleans up old objects. See docs/design.md,
// "Building a site version" and "Scheduling and undo".
//
// Only one runner works at a time. The runner holds a phase record (idle, building, switching or
// cleaning) with a runner id and a lease in this object's storage, and checks it between its steps,
// always before it switches the pointer or deletes an object, so a runner whose lease has passed stops there.

import { version as KAKU_VERSION } from "../../package.json";
import { DurableObject } from "cloudflare:workers";
import { DAY_MS, KEEP, MINUTE_MS, PUBLISH } from "../config";
import { randomId } from "../lib/crypto";
import { isoBefore, nowIso } from "../lib/time";
import { LAST_ERASE_KEY } from "../db/site-state";
import { type FontStyle, fontKey, fontsInUse } from "../fonts/fonts";
import type { BuildInput } from "../render/input";
import { publishedVideos, type VideoServices } from "../render/videos";
import { assetLoader, buildVersion, listedKeys, readBuildInput, readStoredInput, readVersionList } from "./build";
import { APPLIED_GROUPS_SQL, GROUP_IN_PROGRESS_SQL, HELD_FROM_SQL } from "./holds";
import type { SiteOp } from "./ops";
import { forgetPointer, POINTER_KEY, type LivePointer, EMPTY_POINTER } from "./pointer";
import { applyOp, AWAITED_VERSIONS_SQL, settleEntries, WATERMARK_KEY, type StateReader } from "./state";
import { fillSummaries } from "./summary";
import { versionFolder } from "../theme-upload/keys";
import { deletePrefix } from "../theme-upload/store";
import { buildInputKey, OBJECT_PREFIX, versionListKey, type VersionList } from "./version";

type PhaseName = "idle" | "building" | "switching" | "cleaning";

interface Phase {
  phase: PhaseName;
  runnerId: string;
  leaseUntil: number;
}

interface Activation {
  versionId: string;
  generation: number;
  appliedSeq: number;
}

const PHASE_KEY = "phase";
const MAINTENANCE_KEY = "maintenance";
const ACTIVATION_KEY = "activation";
const DELETING_PREFIX = "deleting:";
const RETIRED_PREFIX = "retired:";
const VIDEOS_KEY = "videos";

/** The video services pages embedded at the last build, and when that last changed. */
interface SeenVideos extends VideoServices {
  changedAt?: string;
}
const OPS_PER_RUN = 200;
// Runs cut short in a row before the Publisher builds anyway, so a backlog that keeps growing past one
// run's worth (a flood of approved comments, say) cannot hold every build back for good. A released
// import's group is kept whole regardless (src/publisher/holds.ts), so this ceiling never splits one.
const MAX_SHORT_RUNS_BEFORE_BUILD = 20;
const SHORT_RUNS_KEY = "short-runs";
const SWITCH_ATTEMPTS = 3;
const RETRY_DELAY_MS = MINUTE_MS;
const CLEANUP_DELETES_PER_RUN = 200;
const CLEANUP_LIST_PAGE = 500;
/** Site versions whose rows and files are being deleted. */
const DROPPED_VERSIONS_KEY = "dropped-versions";
/** Each delete takes two files of a site version, and R2 deletes up to 1000 at once. */
const VERSION_DELETE_BATCH = 500;
/** Followed by a site version's ID: the old addresses its stored input has and its list does not answer. The input never changes. */
const SILENT_ADDRESSES_PREFIX = "silent-addresses:";
/** Stored inputs read for that per clean-up run. */
const SILENT_ADDRESS_READS_PER_RUN = 200;
const OBJECT_GRACE_MS = KEEP.siteVersionDays * DAY_MS;
/** Publications removed per clean-up run; each is one row in three tables. */
const PUBLICATION_PRUNE_BATCH = 100;
/** Addresses let go per clean-up run. */
const ADDRESS_RELEASE_BATCH = 1000;
/** Publication ids per statement when a site version's publications are recorded; one JSON array each. */
const RECORD_CHUNK = 500;

class LeaseLost extends Error {}

/** Maintenance mode, kept here rather than in D1 so a Time Travel restore of D1 cannot change it. */
export interface MaintenanceState {
  on: boolean;
  since: string | null;
  /** Raised once per restore; each raise forgets the activation recorded before it. */
  recoveryNumber: number;
}

const MAINTENANCE_OFF: MaintenanceState = { on: false, since: null, recoveryNumber: 0 };

export class Publisher extends DurableObject<Env> {
  async maintenance(): Promise<MaintenanceState> {
    return this.ctx.storage.kv.get<MaintenanceState>(MAINTENANCE_KEY) ?? MAINTENANCE_OFF;
  }

  /** Turns maintenance on or off. Turning it off asks for a run, for whatever waited meanwhile. */
  async setMaintenance(on: boolean): Promise<MaintenanceState> {
    const current = await this.maintenance();
    const next: MaintenanceState = { ...current, on, since: on ? (current.on ? current.since : new Date().toISOString()) : null };
    this.ctx.storage.kv.put(MAINTENANCE_KEY, next);
    if (!on) await this.wake();
    return next;
  }

  /**
   * Called after D1 is restored, while maintenance is on. The restored database no longer knows the
   * site version this object last recorded as live, so that record is dropped instead of being
   * written back into D1 by reconcileActivation. Records of R2 deletions are kept: they describe R2,
   * which a D1 restore does not touch.
   */
  async raiseRecoveryNumber(): Promise<MaintenanceState> {
    const current = await this.maintenance();
    if (!current.on) throw new Error("Turn on maintenance mode before raising the recovery number.");
    const next = { ...current, recoveryNumber: current.recoveryNumber + 1 };
    this.ctx.storage.kv.delete(ACTIVATION_KEY);
    this.ctx.storage.kv.put(MAINTENANCE_KEY, next);
    return next;
  }

  /**
   * Asks for a run now. Called by every request that records a job, the publish queue consumer and the Cron Trigger.
   * A run set for later, such as the retry of a failed build, comes forward. The alarm is set whatever getAlarm says:
   * an overdue one that the runtime lost would otherwise hold back every run after it.
   */
  async wake(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now());
  }

  /** Asks for a run, and answers whether the job is live, at the latest `waitMs` from now. A failed attempt ends the wait. */
  async whenLive(jobId: string, waitMs: number): Promise<boolean> {
    const until = Date.now() + waitMs;
    await this.wake();
    for (;;) {
      // Taken before the read, so a build that ends between the two is not missed.
      const buildEnded = new Promise<void>((resolve) => this.waiting.push(resolve));
      const job = await this.env.DB.prepare("SELECT status, attempts FROM publish_jobs WHERE id = ?").bind(jobId).first<{ status: string; attempts: number }>();
      if (job?.status === "done") return true;
      const left = until - Date.now();
      if (!job || job.status === "failed" || job.status === "superseded" || job.attempts > 0 || left <= 0) return false;
      await Promise.race([buildEnded, new Promise((resolve) => setTimeout(resolve, left))]);
    }
  }

  /** Requests waiting for a build to end. Held in memory: they last no longer than the request. */
  private waiting: (() => void)[] = [];

  private tellWaiting(): void {
    for (const resolve of this.waiting.splice(0)) resolve();
  }

  async status(): Promise<{ phase: PhaseName }> {
    return { phase: this.phase()?.phase ?? "idle" };
  }

  /**
   * Whether a runner is still at work: a phase other than idle whose lease has not passed (a lease
   * left by a crashed runner does not count). Recovery waits for this before a restore, since a
   * runner already under way when maintenance went on stops only at its next check.
   */
  async publishing(): Promise<boolean> {
    const current = this.phase();
    return current !== undefined && current.phase !== "idle" && current.leaseUntil > Date.now();
  }

  async alarm(): Promise<void> {
    // Nothing builds, switches or cleans up during maintenance; setMaintenance(false) wakes it again.
    if ((await this.maintenance()).on) return;
    const runnerId = this.takeLease();
    if (!runnerId) {
      await this.ctx.storage.setAlarm(this.phase()?.leaseUntil ?? Date.now() + PUBLISH.jobLeaseMs);
      return;
    }
    try {
      await this.run(runnerId);
    } catch (error) {
      // A lost lease or maintenance stops the runner between steps; anything else is a real failure.
      if (!(error instanceof LeaseLost)) throw error;
    } finally {
      if (this.phase()?.runnerId === runnerId) this.ctx.storage.kv.put<Phase>(PHASE_KEY, { phase: "idle", runnerId: "", leaseUntil: 0 });
    }
  }

  private phase(): Phase | undefined {
    return this.ctx.storage.kv.get<Phase>(PHASE_KEY);
  }

  /** Takes the lease when no live runner holds it. Storage writes here are one transaction. */
  private takeLease(): string | null {
    const current = this.phase();
    if (current && current.phase !== "idle" && current.leaseUntil > Date.now()) return null;
    const runnerId = randomId();
    this.ctx.storage.kv.put<Phase>(PHASE_KEY, { phase: "building", runnerId, leaseUntil: Date.now() + PUBLISH.jobLeaseMs });
    return runnerId;
  }

  private enter(runnerId: string, phase: PhaseName): void {
    this.check(runnerId);
    this.ctx.storage.kv.put<Phase>(PHASE_KEY, { phase, runnerId, leaseUntil: Date.now() + PUBLISH.jobLeaseMs });
  }

  /**
   * Stops a runner that lost the lease, or that maintenance mode caught under way, and renews the
   * lease for the runner that holds it. Renewing here, between every I/O step, keeps a long first
   * build of a large site from running out of lease in the middle of one phase and being retried
   * forever without a recorded failure. Stopping for maintenance here means nothing more is written
   * once a restore may begin; the run that turning maintenance off asks for picks up the jobs left building.
   */
  private check(runnerId: string): void {
    const current = this.phase();
    const now = Date.now();
    if (!current || current.runnerId !== runnerId || current.leaseUntil < now) throw new LeaseLost("The Publisher lease passed to another runner.");
    if (this.ctx.storage.kv.get<MaintenanceState>(MAINTENANCE_KEY)?.on) throw new LeaseLost("Maintenance mode is on.");
    if (current.leaseUntil - now < PUBLISH.jobLeaseMs / 2) this.ctx.storage.kv.put<Phase>(PHASE_KEY, { ...current, leaseUntil: now + PUBLISH.jobLeaseMs });
  }

  private async run(runnerId: string): Promise<void> {
    this.resolveUnansweredDeletions();
    await this.reconcileActivation();
    const { applied, more } = await this.applyPendingOps(runnerId);
    // A run cut short by OPS_PER_RUN builds nothing: the next run carries on, and the build waits until
    // every operation that may be applied is. A released import's operations, often more than one
    // run's worth, so go live in one build, as the hold promised (src/publisher/holds.ts).
    const inGroup = (await this.env.DB.prepare(GROUP_IN_PROGRESS_SQL).bind(applied, applied).first()) !== null;
    const shortRuns = more ? (this.ctx.storage.kv.get<number>(SHORT_RUNS_KEY) ?? 0) + 1 : 0;
    const defer = inGroup || (more && shortRuns < MAX_SHORT_RUNS_BEFORE_BUILD);
    if (!inGroup) {
      // A runner that lost its lease (or met a restore) meanwhile must not clear groups by its old watermark.
      this.check(runnerId);
      await this.env.DB.prepare(APPLIED_GROUPS_SQL).bind(applied).run();
    }
    this.ctx.storage.kv.put<number>(SHORT_RUNS_KEY, defer ? shortRuns : 0);
    const { results: jobs } = defer ? { results: [] } : await this.env.DB.prepare("SELECT id FROM publish_jobs WHERE status IN ('waiting', 'building') AND op_seq <= ?").bind(applied).all<{ id: string }>();
    try {
      if (jobs.length > 0) await this.buildAndSwitch(runnerId, applied);
      this.tellWaiting();
      // Clean-up reads every kept site version, and a job that came during the build does not wait for it: the last run does it.
      if (!(await this.hasLaterJob())) await this.cleanUp(runnerId);
    } catch (error) {
      if (error instanceof LeaseLost) return;
      await this.recordFailure(error);
      this.tellWaiting();
      return;
    }
    // Jobs that arrived while this run was building or cleaning up get their own run straight away.
    // A group stopped short of its end by a newer hold waits for that hold's release job, not a timer.
    if (!(inGroup && !more) && (await this.hasLaterJob())) await this.ctx.storage.setAlarm(Date.now());
  }

  /** Whether a job waits for a run. Jobs of held operations wait for the hold's release, which sends a job of its own. */
  private async hasLaterJob(): Promise<boolean> {
    const later = await this.env.DB.prepare(`SELECT 1 FROM publish_jobs WHERE status IN ('waiting', 'building') AND op_seq < ${HELD_FROM_SQL} LIMIT 1`).first();
    return later !== null;
  }

  /**
   * Applies the operations numbered after the watermark, in order, up to OPS_PER_RUN of them. Returns
   * the new watermark, and whether more were left for the next run.
   */
  private async applyPendingOps(runnerId: string): Promise<{ applied: number; more: boolean }> {
    const db = this.env.DB;
    await db.prepare("INSERT INTO published_state (key, value_json, op_seq) VALUES (?, '0', 0) ON CONFLICT (key) DO NOTHING").bind(WATERMARK_KEY).run();
    let applied = Number((await db.prepare("SELECT value_json FROM published_state WHERE key = ?").bind(WATERMARK_KEY).first<{ value_json: string }>())?.value_json ?? 0);
    // One statement reads the hold and the operations, so a hold placed meanwhile is never read past.
    const { results } = await db.prepare(`SELECT seq, payload_json FROM site_ops WHERE seq > ? AND seq < ${HELD_FROM_SQL} ORDER BY seq LIMIT ?`).bind(applied, OPS_PER_RUN).all<{ seq: number; payload_json: string }>();
    for (const row of results) {
      this.check(runnerId);
      if (!(await applyOp(db, this.reader(), JSON.parse(row.payload_json) as SiteOp, row.seq, applied))) break;
      applied = row.seq;
    }
    // On every run: one that stopped right after its operations leaves this to the next, which may have none to apply.
    this.check(runnerId);
    await settleEntries(db);
    // More operations than one run applies: come back for the rest straight away.
    const more = results.length === OPS_PER_RUN;
    if (more) await this.ctx.storage.setAlarm(Date.now());
    return { applied, more };
  }

  private reader(): StateReader {
    const db = this.env.DB;
    return {
      get: async (key) => {
        const row = await db.prepare("SELECT value_json FROM published_state WHERE key = ?").bind(key).first<{ value_json: string }>();
        return row ? (JSON.parse(row.value_json) as unknown) : undefined;
      },
      publicationPath: async (id) => (await db.prepare("SELECT json_extract(data_json, '$.path') AS path FROM entry_publications WHERE id = ?").bind(id).first<{ path: string }>())?.path ?? null,
      buildInput: (siteVersionId) => readStoredInput(this.env, siteVersionId),
    };
  }

  private async readPointer(): Promise<{ pointer: LivePointer; etag: string | null }> {
    const object = await this.env.MEDIA.get(POINTER_KEY);
    return object ? { pointer: (await object.json()) as LivePointer, etag: object.etag } : { pointer: EMPTY_POINTER, etag: null };
  }

  /** Adds when the video services that pages embed last changed, so an unrelated edit never moves the policy's date. */
  private withVideosDate(input: BuildInput): BuildInput {
    const { youtube, vimeo } = publishedVideos(input.entries);
    const seen = this.ctx.storage.kv.get<SeenVideos>(VIDEOS_KEY) ?? { youtube: false, vimeo: false };
    const changed = seen.youtube !== youtube || seen.vimeo !== vimeo;
    const now: SeenVideos = changed ? { youtube, vimeo, changedAt: input.builtAt } : seen;
    if (changed) this.ctx.storage.kv.put(VIDEOS_KEY, now);
    return now.changedAt ? { ...input, videosChangedAt: now.changedAt } : input;
  }

  private async buildAndSwitch(runnerId: string, applied: number): Promise<void> {
    const db = this.env.DB;
    const now = nowIso();
    await db.prepare("UPDATE publish_jobs SET status = 'building', lease_until = ?, updated_at = ? WHERE status = 'waiting' AND op_seq <= ?").bind(new Date(Date.now() + PUBLISH.jobLeaseMs).toISOString(), now, applied).run();
    for (let attempt = 1; attempt <= SWITCH_ATTEMPTS; attempt++) {
      this.enter(runnerId, "building");
      const { pointer, etag } = await this.readPointer();
      const previous = pointer.versionId ? await readVersionList(this.env, pointer.versionId) : null;
      const versionId = randomId();
      // Taken before the read, so an erase that lands between the two counts as later than this version.
      const startedAt = nowIso();
      const input = this.withVideosDate(await readBuildInput(this.env));
      await db
        .prepare("INSERT INTO site_versions (id, generation, list_key, build_input_key, applied_seq, status, started_at, fonts_json, theme) VALUES (?, ?, ?, ?, ?, 'building', ?, ?, ?)")
        .bind(versionId, pointer.generation + 1, versionListKey(versionId), buildInputKey(versionId), input.appliedSeq, startedAt, JSON.stringify(fontsInUse(input.fonts ?? [], input.settings.appearance).map((font) => font.id)), input.settings.appearance.theme)
        .run();
      await recordPublications(db, versionId, input.entries.map((entry) => entry.publicationId));
      this.check(runnerId);
      await buildVersion(this.env, versionId, input, previous, (hash) => this.objectName(hash), assetLoader(this.env), () => this.check(runnerId));
      this.enter(runnerId, "switching");
      const next: LivePointer = { generation: pointer.generation + 1, versionId, activationId: randomId(), adminPath: input.adminPath, drawnBy: KAKU_VERSION };
      // R2 answers null, not an error, when the pointer changed since it was read: build again on top of it.
      const written = await this.env.MEDIA.put(POINTER_KEY, JSON.stringify(next), { httpMetadata: { contentType: "application/json" }, ...(etag ? { onlyIf: { etagMatches: etag } } : {}) });
      if (!written) {
        await db.prepare("UPDATE site_versions SET status = 'failed', error = 'The live site changed during the build.' WHERE id = ?").bind(versionId).run();
        continue;
      }
      this.ctx.storage.kv.put<Activation>(ACTIVATION_KEY, { versionId, generation: next.generation, appliedSeq: input.appliedSeq });
      await forgetPointer(this.env);
      await this.markLive({ versionId, generation: next.generation, appliedSeq: input.appliedSeq });
      // The summary is written once the version is live, so Site versions never has to work it out
      // on a page load; a failure here leaves it null and the list fills it in on its next load.
      await fillSummaries(this.env.DB, [{ id: versionId, generation: next.generation, applied_seq: input.appliedSeq, status: "live", summary: null }]).catch((error) => console.error("Site version summary failed", error));
      return;
    }
    throw new Error("The live site kept changing during the build.");
  }

  /** Brings D1 in line with the activation this object recorded. Safe to repeat. */
  private async markLive(activation: Activation): Promise<void> {
    const db = this.env.DB;
    const now = nowIso();
    await db.batch([
      db.prepare("UPDATE site_versions SET status = 'replaced' WHERE status = 'live' AND id != ?").bind(activation.versionId),
      db.prepare("UPDATE site_versions SET status = 'live', generation = ?, live_at = COALESCE(live_at, ?), error = NULL WHERE id = ?").bind(activation.generation, now, activation.versionId),
      db.prepare("UPDATE publish_jobs SET status = 'done', lease_until = NULL, error = NULL, updated_at = ? WHERE status IN ('waiting', 'building') AND op_seq <= ?").bind(now, activation.appliedSeq),
    ]);
  }

  /** If D1 failed after a switch, the recorded activation is replayed into D1 on the next run. */
  private async reconcileActivation(): Promise<void> {
    const activation = this.ctx.storage.kv.get<Activation>(ACTIVATION_KEY);
    if (!activation) return;
    const row = await this.env.DB.prepare("SELECT status FROM site_versions WHERE id = ?").bind(activation.versionId).first<{ status: string }>();
    if (row && row.status !== "live" && row.status !== "replaced") await this.markLive(activation);
  }

  private async recordFailure(error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ message: "site version build failed", error: message }));
    const now = nowIso();
    const db = this.env.DB;
    await db.batch([
      db.prepare("UPDATE site_versions SET status = 'failed', error = ? WHERE status = 'building'").bind(message.slice(0, 500)),
      db
        .prepare("UPDATE publish_jobs SET attempts = attempts + 1, error = ?, lease_until = NULL, status = CASE WHEN attempts + 1 >= ? THEN 'failed' ELSE 'waiting' END, updated_at = ? WHERE status IN ('waiting', 'building')")
        .bind(message.slice(0, 500), PUBLISH.maxAttempts, now),
    ]);
    const waiting = await db.prepare("SELECT 1 FROM publish_jobs WHERE status = 'waiting' LIMIT 1").first();
    if (waiting) await this.ctx.storage.setAlarm(Date.now() + RETRY_DELAY_MS);
  }

  /** The object name for content. A name retired by an unanswered deletion is never written again. */
  private objectName(hash: string): string {
    const generation = this.ctx.storage.kv.get<number>(`${RETIRED_PREFIX}${hash}`);
    return generation ? `${hash}.g${generation}` : hash;
  }

  private retire(key: string): void {
    const hash = key.slice(OBJECT_PREFIX.length).split(".g")[0] ?? "";
    const current = this.ctx.storage.kv.get<number>(`${RETIRED_PREFIX}${hash}`) ?? 0;
    this.ctx.storage.kv.put(`${RETIRED_PREFIX}${hash}`, current + 1);
  }

  /** A deletion sent with no recorded answer (a crash or restart) retires that name for good. */
  private resolveUnansweredDeletions(): void {
    for (const [record] of this.ctx.storage.kv.list({ prefix: DELETING_PREFIX })) {
      this.retire(record.slice(DELETING_PREFIX.length));
      this.ctx.storage.kv.delete(record);
    }
  }

  /**
   * The site versions to let go of. Kept with their pages are the last 20 and any from the last 30 days, except those
   * started before the latest erase. Those may still show the erased comments and Make live
   * refuses them, so they are dropped (the live one only once it is replaced), and their files then
   * leave R2 within the 30-day grace below.
   */
  private async outdatedVersions(): Promise<string[]> {
    const [versions, erase, awaited] = await this.env.DB.batch<Record<string, unknown>>([
      this.env.DB.prepare("SELECT id, started_at, status FROM site_versions WHERE status IN ('live', 'replaced') ORDER BY started_at DESC"),
      this.env.DB.prepare("SELECT value FROM site_state WHERE key = ?").bind(LAST_ERASE_KEY),
      this.env.DB.prepare(AWAITED_VERSIONS_SQL),
    ]);
    // A Make live that waits, behind an import for one, reads its version when its turn comes. It is built from the
    // entries there and today's comments, so an erase since then does not bring erased data back.
    const isAwaited = new Set((awaited?.results ?? []).map((row) => row.id));
    const lastErase = (erase?.results[0]?.value as string | undefined) ?? "";
    const since = isoBefore(KEEP.siteVersionDays * DAY_MS);
    const isKept = (row: { id: string; started_at: string; status: string }, index: number) =>
      row.status === "live" || isAwaited.has(row.id) || (row.started_at >= lastErase && (index < KEEP.siteVersions || row.started_at >= since));
    return ((versions?.results ?? []) as { id: string; started_at: string; status: string }[]).filter((row, index) => !isKept(row, index)).map((row) => row.id);
  }

  /**
   * Forgets the site versions no longer kept and deletes their lists and inputs. The rows go first, in one statement
   * that leaves a version some Make live asks for meanwhile. The names are recorded here before that, so a run that stops
   * in between leaves no file behind: they can hold what visitors had erased. A recorded version whose row is there again,
   * as after a restore of the database, is judged like any other: only `dropped` loses its row.
   */
  private async deleteVersions(runnerId: string, dropped: string[]): Promise<void> {
    const ids = [...new Set([...(this.ctx.storage.kv.get<string[]>(DROPPED_VERSIONS_KEY) ?? []), ...dropped])];
    if (ids.length === 0) return;
    this.ctx.storage.kv.put(DROPPED_VERSIONS_KEY, ids);
    const asked = JSON.stringify(ids);
    this.check(runnerId);
    const [, , left] = await this.env.DB.batch<{ id: string }>([
      this.env.DB.prepare(`DELETE FROM site_versions WHERE id IN (SELECT value FROM json_each(?)) AND status = 'replaced' AND id NOT IN (${AWAITED_VERSIONS_SQL})`).bind(JSON.stringify(dropped)),
      this.env.DB.prepare("DELETE FROM site_version_publications WHERE version_id IN (SELECT value FROM json_each(?)) AND version_id NOT IN (SELECT id FROM site_versions)").bind(asked),
      this.env.DB.prepare("SELECT id FROM site_versions WHERE id IN (SELECT value FROM json_each(?))").bind(asked),
    ]);
    const stays = new Set((left?.results ?? []).map((row) => row.id));
    const gone = ids.filter((id) => !stays.has(id));
    // What is left is recorded after every batch, so a run that stops goes on from there.
    while (gone.length > 0) {
      const batch = gone.splice(0, VERSION_DELETE_BATCH);
      this.check(runnerId);
      await this.env.MEDIA.delete(batch.flatMap((id) => [versionListKey(id), buildInputKey(id)]));
      for (const id of batch) this.ctx.storage.kv.delete(`${SILENT_ADDRESSES_PREFIX}${id}`);
      this.ctx.storage.kv.put(DROPPED_VERSIONS_KEY, gone);
    }
    this.ctx.storage.kv.delete(DROPPED_VERSIONS_KEY);
  }

  /**
   * Mark and sweep: objects used by a kept site version are marked; an unmarked object is deleted
   * once it was stored more than 30 days ago. Each deletion is recorded here before it is sent and settled when R2 answers.
   */
  private async cleanUp(runnerId: string): Promise<void> {
    this.enter(runnerId, "cleaning");
    await this.deleteVersions(runnerId, await this.outdatedVersions());
    // Every version that is still there keeps what it is drawn with, whatever its age is by now: Make live accepts it.
    const { results: left } = await this.env.DB.prepare("SELECT id FROM site_versions WHERE status IN ('live', 'replaced')").all<{ id: string }>();
    const kept = left.map((row) => row.id);
    const marked = new Set<string>();
    const redirected = new Set<string>();
    let silentReads = 0;
    let knowsEveryAddress = true;
    for (const versionId of kept) {
      const list: VersionList | null = await readVersionList(this.env, versionId);
      this.check(runnerId);
      const silentKey = `${SILENT_ADDRESSES_PREFIX}${versionId}`;
      let silent = this.ctx.storage.kv.get<string[]>(silentKey);
      if (!silent && silentReads++ < SILENT_ADDRESS_READS_PER_RUN) {
        const input = await readStoredInput(this.env, versionId);
        this.check(runnerId);
        silent = (input?.redirects ?? []).map((redirect) => redirect.from).filter((path) => !list?.redirects[path]);
        this.ctx.storage.kv.put(silentKey, silent);
      }
      if (silent) for (const path of silent) redirected.add(path);
      else knowsEveryAddress = false;
      if (!list) continue;
      for (const key of listedKeys(list)) marked.add(key);
      for (const path of Object.keys(list.redirects)) redirected.add(path);
    }
    await this.settleAbandonedVersions(runnerId);
    await this.prunePublications(runnerId, kept);
    // A run that has not read every version yet lets go of none, and the next one reads on.
    if (knowsEveryAddress) await this.releaseAddresses(runnerId, redirected);
    await this.deleteRemovedFonts(runnerId, kept);
    await this.deleteRemovedThemeVersions(runnerId, kept);
    const cutoff = Date.now() - OBJECT_GRACE_MS;
    let deletions = 0;
    let cursor: string | undefined;
    do {
      const page = await this.env.MEDIA.list({ prefix: OBJECT_PREFIX, cursor, limit: CLEANUP_LIST_PAGE });
      for (const object of page.objects) {
        if (marked.has(object.key) || object.uploaded.getTime() > cutoff) continue;
        if (deletions++ >= CLEANUP_DELETES_PER_RUN) return;
        this.check(runnerId);
        await this.deleteObject(object.key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }

  /**
   * Deletes the files of removed fonts that no kept site version draws (site_versions.fonts_json lists
   * the uploaded fonts its heading and body fonts used), so Make live always finds them. A version recorded before site_versions.fonts_json existed has
   * NULL there and keeps every removed font until it is no longer kept. The row goes once its files do.
   */
  private async deleteRemovedFonts(runnerId: string, kept: string[]): Promise<void> {
    const { results } = await this.env.DB.prepare(
      `SELECT r.id, r.styles_json FROM removed_fonts r
       WHERE NOT EXISTS (
         SELECT 1 FROM site_versions v WHERE v.id IN (SELECT value FROM json_each(?1))
           AND (v.fonts_json IS NULL OR EXISTS (SELECT 1 FROM json_each(v.fonts_json) used WHERE used.value = r.id))
       )
       LIMIT ?2`,
    )
      .bind(JSON.stringify(kept), CLEANUP_DELETES_PER_RUN)
      .all<{ id: string; styles_json: string }>();
    for (const font of results) {
      this.check(runnerId);
      await this.env.MEDIA.delete((JSON.parse(font.styles_json) as FontStyle[]).map((style) => fontKey(font.id, style)));
      await this.env.DB.prepare("DELETE FROM removed_fonts WHERE id = ?").bind(font.id).run();
    }
  }

  /**
   * Deletes the files of deleted uploaded themes' versions that no kept site version was built with
   * (site_versions.theme holds the appearance setting's theme value, uploaded-<theme>-<version>), so
   * Make live on a kept site version always finds its theme. A site version recorded before that
   * column existed has NULL there and keeps every removed version until it is no longer kept.
   */
  private async deleteRemovedThemeVersions(runnerId: string, kept: string[]): Promise<void> {
    const { results } = await this.env.DB.prepare(
      `SELECT r.id, r.theme_id FROM removed_theme_versions r
       WHERE NOT EXISTS (
         SELECT 1 FROM site_versions v WHERE v.id IN (SELECT value FROM json_each(?1))
           AND (v.theme IS NULL OR v.theme = 'uploaded-' || r.theme_id || '-' || r.id)
       )
       LIMIT ?2`,
    )
      .bind(JSON.stringify(kept), CLEANUP_DELETES_PER_RUN)
      .all<{ id: string; theme_id: string }>();
    for (const version of results) {
      this.check(runnerId);
      await deletePrefix(this.env, versionFolder({ themeId: version.theme_id, versionId: version.id }));
      await this.env.DB.prepare("DELETE FROM removed_theme_versions WHERE id = ?").bind(version.id).run();
    }
  }

  /**
   * A version still marked building at clean-up was left by a runner that lost its lease: this
   * runner holds the lease now, so nothing is building it, and it never goes live (the next run
   * builds afresh). The lease-time margin keeps a version whose runner only just stopped out of it.
   * Marking it failed lets its publications be pruned, and a failed version's publication rows go
   * too, since Make live never brings a failed version back.
   */
  private async settleAbandonedVersions(runnerId: string): Promise<void> {
    const db = this.env.DB;
    await db.batch([
      db.prepare("UPDATE site_versions SET status = 'failed', error = COALESCE(error, 'The build stopped before it finished.') WHERE status = 'building' AND started_at < ?").bind(isoBefore(PUBLISH.jobLeaseMs)),
      db.prepare("DELETE FROM site_version_publications WHERE version_id IN (SELECT id FROM site_versions WHERE status = 'failed')"),
    ]);
    this.check(runnerId);
  }

  /**
   * Fills site_version_publications for kept site versions built before it existed, from their
   * stored build input. A version whose input is gone cannot be made live again (Make live reads
   * it), so it needs no publication and is marked recorded with none.
   */
  private async recordOlderVersions(runnerId: string, kept: string[]): Promise<void> {
    if (kept.length === 0) return;
    const { results } = await this.env.DB.prepare("SELECT id FROM site_versions WHERE publications_recorded = 0 AND id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(kept)).all<{ id: string }>();
    for (const { id } of results) {
      const input = await readStoredInput(this.env, id);
      this.check(runnerId);
      await recordPublications(this.env.DB, id, input?.entries.map((entry) => entry.publicationId) ?? []);
      this.check(runnerId);
    }
  }

  /**
   * Deletes publications nothing can show again, with their media references, so media they alone
   * used become trashable. Their address holds are left to releaseAddresses. A publication stays while
   * an entry points at it (published or scheduled), while the published state names it (an entry on the site or a
   * schedule waiting), while an operation not yet applied names it, while a kept site version was
   * built from it, and for the same 30 days of grace that site version objects get. Runs only once
   * every kept site version's publications are recorded, so a version built before the record
   * existed never loses one. Bounded per run; the next run takes the rest.
   */
  private async prunePublications(runnerId: string, kept: string[]): Promise<void> {
    await this.recordOlderVersions(runnerId, kept);
    const db = this.env.DB;
    // A version left building by a lost lease never goes live (the next run builds afresh), so only
    // live and replaced versions must be recorded before anything is pruned.
    const unrecorded = await db.prepare("SELECT 1 FROM site_versions WHERE status IN ('live', 'replaced') AND publications_recorded = 0 LIMIT 1").first();
    this.check(runnerId);
    if (unrecorded) return;
    const { results } = await db
      .prepare(
        `SELECT p.id FROM entry_publications p
         WHERE p.published_at < ?
           AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.published_publication_id = p.id)
           AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.scheduled_publication_id = p.id)
           AND NOT EXISTS (SELECT 1 FROM published_state s WHERE s.key LIKE 'entry:%' AND json_extract(s.value_json, '$') = p.id)
           AND NOT EXISTS (SELECT 1 FROM published_state s WHERE s.key LIKE 'schedule:%' AND json_extract(s.value_json, '$.publicationId') = p.id)
           AND NOT EXISTS (SELECT 1 FROM site_ops o WHERE o.seq > (SELECT CAST(value_json AS INTEGER) FROM published_state WHERE key = ?) AND json_extract(o.payload_json, '$.publicationId') = p.id)
           AND NOT EXISTS (SELECT 1 FROM site_version_publications r JOIN site_versions v ON v.id = r.version_id WHERE r.publication_id = p.id AND (v.status IN ('live', 'replaced') OR (v.status = 'building' AND v.started_at >= ?)))
         LIMIT ?`,
      )
      .bind(isoBefore(OBJECT_GRACE_MS), WATERMARK_KEY, isoBefore(PUBLISH.jobLeaseMs), PUBLICATION_PRUNE_BATCH)
      .all<{ id: string }>();
    this.check(runnerId);
    if (results.length === 0) return;
    const ids = JSON.stringify(results.map((row) => row.id));
    await db.batch([
      db.prepare("DELETE FROM media_refs WHERE ref_kind = 'publication' AND ref_id IN (SELECT value FROM json_each(?))").bind(ids),
      db.prepare("DELETE FROM entry_publications WHERE id IN (SELECT value FROM json_each(?))").bind(ids),
    ]);
    this.check(runnerId);
  }

  /**
   * Lets go of the addresses held only by publications that are gone, or by nothing, so another entry can take them. An address stays
   * its entry's while it answers as a redirect: on the site now, or in a kept site version, which Make
   * live can bring back. `redirected` has those, and the old addresses such a version holds for entries that were off the site.
   */
  private async releaseAddresses(runnerId: string, redirected: ReadonlySet<string>): Promise<void> {
    const db = this.env.DB;
    const ended = `path_holds.holder_kind = 'publication' AND NOT EXISTS (SELECT 1 FROM entry_publications p WHERE p.id = path_holds.holder_id)
      AND NOT EXISTS (SELECT 1 FROM published_state s WHERE s.key = 'redirect:' || path_holds.path)`;
    const unheld = `path_owners.owner_kind = 'entry' AND NOT EXISTS (SELECT 1 FROM path_holds h WHERE h.path = path_owners.path)
      AND NOT EXISTS (SELECT 1 FROM published_state s WHERE s.key = 'redirect:' || path_owners.path)`;
    const { results } = await db.prepare(`SELECT path FROM path_holds WHERE ${ended} UNION SELECT path FROM path_owners WHERE ${unheld}`).all<{ path: string }>();
    this.check(runnerId);
    const free = results.map(({ path }) => path).filter((path) => !redirected.has(path)).slice(0, ADDRESS_RELEASE_BATCH);
    if (free.length === 0) return;
    const paths = JSON.stringify(free);
    await db.batch([
      db.prepare(`DELETE FROM path_holds WHERE path IN (SELECT value FROM json_each(?)) AND ${ended}`).bind(paths),
      db.prepare(`DELETE FROM path_owners WHERE path IN (SELECT value FROM json_each(?)) AND ${unheld}`).bind(paths),
    ]);
    this.check(runnerId);
  }

  private async deleteObject(key: string): Promise<void> {
    const record = `${DELETING_PREFIX}${key}`;
    this.ctx.storage.kv.put(record, nowIso());
    try {
      await this.env.MEDIA.delete(key);
    } catch (error) {
      // An unclear answer may still delete the object later; the name is never used again.
      console.error(JSON.stringify({ message: "object deletion failed; name retired", key, error: String(error) }));
      this.retire(key);
    }
    this.ctx.storage.kv.delete(record);
  }
}

/** Records the publications a site version was built from, and marks the version recorded, in one batch. */
async function recordPublications(db: D1Database, versionId: string, publicationIds: string[]): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  for (let start = 0; start < publicationIds.length; start += RECORD_CHUNK) {
    statements.push(
      db.prepare("INSERT INTO site_version_publications (version_id, publication_id) SELECT ?, value FROM json_each(?) WHERE true ON CONFLICT DO NOTHING").bind(versionId, JSON.stringify(publicationIds.slice(start, start + RECORD_CHUNK))),
    );
  }
  statements.push(db.prepare("UPDATE site_versions SET publications_recorded = 1 WHERE id = ?").bind(versionId));
  await db.batch(statements);
}
