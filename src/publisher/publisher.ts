// The Publisher Durable Object: one per site, it applies site_ops in number order, builds site
// versions one at a time, switches the live pointer and cleans up old objects. See docs/design.md,
// "Building a site version" and "Scheduling and undo".
//
// Only one runner works at a time. The runner holds a phase record (idle, building, switching or
// cleaning) with a runner id and a lease in this object's storage, and checks it between its steps,
// always before it switches the pointer or deletes an object, so a runner whose lease has passed stops there.

import { SweepMarks } from "./sweep-marks";
import { presentation } from "./snapshot";
import { secondaryKey } from "./secondary";
import { DurableObject } from "cloudflare:workers";
import { DAY_MS, HOUR_MS, KEEP, MINUTE_MS, PUBLISH } from "../config";
import { randomId, sha256Hex } from "../lib/crypto";
import { isoBefore, nowIso } from "../lib/time";
import { type DraftRef, readAppearanceDraft } from "../db/appearance-drafts";
import { LAST_ERASE_KEY } from "../db/site-state";
import { type FontStyle, fontKey, fontsInUse } from "../fonts/fonts";
import type { BuildInput } from "../render/input";
import type { VideoServices } from "../render/videos";
import { assetLoader, listedKeys, objectStore, readBuildSource, readStoredInput, readVersionList, storeVersion } from "./build";
import { validateDesign, readContent } from "./serve";
import { activateReader, retireReaders, stageReader, type Ready } from "./reader-index";
import { bulkRemainder } from "./bulk";
import { increment, patch } from "./incremental";
import { catalogKeys } from "./catalog";
import { comparableList, directory, readStoredDesign } from "./build";
import { assetInputs, designOnly, designInput, prepareDesign, preparedFor, storeDesign, validationKey, type PreparedDesign } from "./design";
import { drawSite } from "./draw";
import { DrawnFiles } from "./drawn";
import { APPLIED_GROUPS_SQL, GROUP_IN_PROGRESS_SQL, HELD_FROM_SQL } from "./holds";
import { changesInTheme } from "./look";
import { IS_REDRAW_SQL, recordRedraw, retryAfterMs, type SiteOp } from "./ops";
import { RENDERER_REVISION } from "../../themes/revision.generated";
import { POINTER_KEY, type LivePointer, EMPTY_POINTER } from "./pointer";
import { applyOp, AWAITED_VERSIONS_SQL, WATERMARK_KEY, type StateReader } from "./state";
import { afterMakeLive, diffVersionLists, fillSummaries, type VersionDiff } from "./summary";
import { versionFolder } from "../theme-upload/keys";
import { deletePrefix, manifestForKey } from "../theme-upload/store";
import { buildInputKey, OBJECT_PREFIX, versionListKey, type VersionList } from "./version";

type PhaseName = "idle" | "building" | "switching" | "cleaning";

interface Phase {
  phase: PhaseName;
  runnerId: string;
  leaseUntil: number;
}

interface Activation {
  reader?: Ready;
  versionId: string;
  generation: number;
  appliedSeq: number;
  edits?: { root: string; ids: string[] };
  secondary?: boolean;
  bulk?: boolean;
}

/** A switch under way: what the pointer names once it is made. */
interface Switching extends Activation {
  activationId: string;
}

const NOTHING_LISTED: VersionList = { id: "", paths: {}, redirects: {}, notFound: { key: "", type: "" } };

const PHASE_KEY = "phase";
const MAINTENANCE_KEY = "maintenance";
const ACTIVATION_KEY = "activation";
const SWITCHING_KEY = "switching";
const DELETING_PREFIX = "deleting:";
const RETIRED_PREFIX = "retired:";
const VIDEOS_KEY = "videos";

/** The video services pages embedded at the last build, and when that last changed. */
interface SeenVideos extends VideoServices {
  changedAt?: string;
}
/** The look to draw ahead of its save (Publisher.prepare). A newer one takes its place. */
const CANDIDATE_KEY = "candidate";
interface Candidate {
  id: string;
  userId: string;
  draft: DraftRef;
  /** Use this theme was pressed, so a save is likely: it neither rests first nor counts towards the hour's number. */
  chosen: boolean;
  askedAt: number;
  due: number;
}
/** The looks drawn in the last hour, and when each was asked for. */
const DESIGN_KEY = "prepared-design";
const PREPARED_KEY = "prepared-looks";
const OPS_PER_RUN = 200;
// Runs cut short in a row before the Publisher builds anyway, so a backlog that keeps growing past one
// run's worth (a flood of approved comments, say) cannot hold every build back for good. A released
// import's group is kept whole regardless (src/publisher/holds.ts), so this ceiling never splits one.
const MAX_SHORT_RUNS_BEFORE_BUILD = 20;
const SHORT_RUNS_KEY = "short-runs";
const SWITCH_ATTEMPTS = 3;
/** Writes of the pointer before a build counts as failed. R2 takes one write of an object a second and refuses faster ones. */
const POINTER_WRITES = 4;
/** The wait before the second write; it doubles each time, and up to half of it again is added at random. */
const POINTER_WRITE_PAUSE_MS = 500;
const CLEANUP_DELETES_PER_RUN = 200;
const CLEANUP_LIST_PAGE = 500;
/** Site versions whose rows and files are being deleted. */
const DROPPED_VERSIONS_KEY = "dropped-versions";
/** Each delete takes up to three files of a site version, and R2 deletes up to 1000 at once. */
const VERSION_DELETE_BATCH = 333;
/** Followed by a site version's ID: the old addresses its stored input has and its list does not answer. The input never changes. */
const SILENT_ADDRESSES_PREFIX = "silent-addresses:";
/** When the last sweep of stored objects ended. */
const SWEPT_KEY = "objects-swept-at";
/** The unheld addresses that redirected in a kept site version when the lists were last read. */
const REDIRECTING_KEY = "redirecting-addresses";
const ADDRESS_CURSOR = "address-scan-after";
const ENDED_HOLD_SQL = `path_holds.holder_kind = 'publication' AND NOT EXISTS (SELECT 1 FROM entry_publications p WHERE p.id = path_holds.holder_id)
  AND NOT EXISTS (SELECT 1 FROM published_state s WHERE s.key = 'redirect:' || path_holds.path)`;
const UNHELD_OWNER_SQL = `path_owners.owner_kind = 'entry' AND NOT EXISTS (SELECT 1 FROM path_holds h WHERE h.path = path_owners.path)
  AND NOT EXISTS (SELECT 1 FROM published_state s WHERE s.key = 'redirect:' || path_owners.path)`;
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
    this.ctx.storage.kv.delete(SWITCHING_KEY);
    this.ctx.storage.kv.put(MAINTENANCE_KEY, next);
    return next;
  }

  /**
   * Asks for a run now. Called by every request that records a job, the publish queue consumer and the Cron Trigger.
   * A run set for later, such as the retry of a failed build, comes forward. The alarm is set whatever getAlarm says:
   * an overdue one that the runtime lost would otherwise hold back every run after it.
   */
  async wake(): Promise<void> {
    this.isAskedToRun = true;
    await this.ctx.storage.setAlarm(Date.now());
  }

  /**
   * What making `versionId` live would change, when it brings back these entries. Answered here because this object knows
   * which of its pages are drawn already. It only reads, so a build under way goes on; null when the version is gone.
   */
  async makeLiveDiff(versionId: string, liveId: string | null, entryIds: string[]): Promise<VersionDiff | null> {
    const target = await readStoredInput(this.env, versionId);
    if (!target) return null;
    const live = liveId ? await readStoredInput(this.env, liveId) : null;
    const liveList = liveId && live ? await comparableList(this.env, liveId, live) : null;
    const shown = new Set(entryIds);
    const restored = { ...target, entries: target.entries.filter((entry) => shown.has(entry.entryId)) };
    return diffVersionLists(liveList, await afterMakeLive(this.env, restored, liveList, live, this.drawn().forComparing()));
  }

  /**
   * Called when a visitor's page is listed and its object is not in storage. The page is drawn again under a new name,
   * because a deletion that is still on its way could take the old one again.
   */
  async replaceMissing(key: string): Promise<void> {
    if ((await this.maintenance()).on || !key.startsWith(OBJECT_PREFIX) || (await this.env.MEDIA.head(key))) return;
    const name = key.slice(OBJECT_PREFIX.length);
    if (this.objectName(name.split(".g")[0]!) === name) this.retire(key);
    this.drawn().forgetKey(key);
    if (await recordRedraw(this.env.DB, `missing:${name}`)) await this.wake();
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

  /** Raised by wake, so drawing a look that is only tried makes way for a save. Held in memory: the alarm that wake sets outlasts it. */
  private isAskedToRun = false;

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

  /**
   * Prepare immutable assets only. A later save can reuse them even if it
   * arrives during the preview. The candidate never publishes a page.
   */
  async prepare(userId: string, draft: DraftRef, chosen = false): Promise<void> {
    if ((await this.maintenance()).on) return;
    const now = Date.now();
    const due = chosen ? now : now + PUBLISH.prepareAfterMs;
    const [set, own] = [await this.ctx.storage.getAlarm(), this.ctx.storage.kv.get<Candidate>(CANDIDATE_KEY)?.due];
    this.ctx.storage.kv.put<Candidate>(CANDIDATE_KEY, { id: randomId(), userId, draft, chosen, askedAt: now, due });
    // A chosen look can preempt a cleanup alarm, including an expired lease
    // alarm. Leave a failed build's retry interval intact.
    if (set === null || set === own) return this.ctx.storage.setAlarm(due);
    if (!chosen && !(set > due && this.ctx.storage.kv.get<Activation>(ACTIVATION_KEY)?.bulk)) return;
    const retry = await this.env.DB.prepare("SELECT 1 FROM publish_jobs WHERE status='waiting' AND attempts>0 LIMIT 1").first();
    if (!retry && this.candidate()?.due === due) await this.ctx.storage.setAlarm(due);
  }

  private candidate(): Candidate | undefined {
    return this.ctx.storage.kv.get<Candidate>(CANDIDATE_KEY);
  }

  private async drawCandidate(runnerId: string): Promise<void> {
    const candidate = this.candidate();
    if (!candidate) return;
    const isCurrent = () => this.candidate()?.id === candidate.id;
    const drop = () => void (isCurrent() && this.ctx.storage.kv.delete(CANDIDATE_KEY));
    const now = Date.now();
    if (candidate.due > now) return this.ctx.storage.setAlarm(candidate.due);
    const draft = now - candidate.askedAt < PUBLISH.prepareWithinMs ? await readAppearanceDraft(this.env.DB, candidate.userId, candidate.draft) : null;
    if (!draft || !(candidate.chosen || this.mayPrepare(candidate))) return drop();
    try {
      const { pointer } = await this.readPointer();
      const input = await designInput(this.env, pointer, 0);
      const { theme } = draft.appearance;
      Object.assign(input, await changesInTheme(this.env.DB, input, theme, await manifestForKey(this.env.DB, theme), draft));
      this.enter(runnerId, "building");
      const drawn = this.drawn();
      const over = Date.now() + PUBLISH.drawMs;
      const objects = objectStore(this.env, (hash) => this.objectName(hash), (key) => drawn.isStored(key));
      const isOver = () => this.isAskedToRun || !isCurrent() || Date.now() >= over;
      const site = await prepareDesign(this.env, input, drawn, objects, () => this.check(runnerId), isOver, true);
      if (site) {
        const { assets, stylesheets, assetUrls } = site;
        const prepared: PreparedDesign = { assets, stylesheets, assetUrls,
          signature: await sha256Hex(assetInputs(site.input)), expires: now + PUBLISH.prepareWithinMs };
        if (pointer.contentId && pointer.versionId && !isOver()) {
          const prior = await readStoredDesign(this.env, pointer.versionId);
          if (!isOver()) {
            site.changes = prior?.directory ? await directory(this.env, prior.directory) : prior?.changes;
            await validateDesign(this.env, pointer.contentId, site);
            prepared.validated = await validationKey(pointer, input);
          }
        }
        this.check(runnerId);
        if (isCurrent() && JSON.stringify(prepared).length <= 32768) this.ctx.storage.kv.put(DESIGN_KEY, prepared);
        drop();
      }
    } catch (error) {
      if (error instanceof LeaseLost) throw error;
      // The save draws what is missing, and reports the failure if there is one.
      console.error("Drawing a look ahead of its save failed", error);
      drop();
    }
    if (this.candidate() && !this.isAskedToRun) await this.ctx.storage.setAlarm(Math.max(Date.now(), this.candidate()!.due));
  }

  /** Counts each look once, however many runs it takes. */
  private mayPrepare(candidate: Candidate): boolean {
    const hourAgo = Date.now() - HOUR_MS;
    const counted = (this.ctx.storage.kv.get<Pick<Candidate, "id" | "askedAt">[]>(PREPARED_KEY) ?? []).filter(({ askedAt }) => askedAt > hourAgo);
    if (counted.some(({ id }) => id === candidate.id)) return true;
    if (counted.length >= PUBLISH.preparedPerHour) return false;
    this.ctx.storage.kv.put(PREPARED_KEY, [...counted, { id: candidate.id, askedAt: candidate.askedAt }]);
    return true;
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
    this.isAskedToRun = false;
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
    const { results: jobs } = defer ? { results: [] } : await this.env.DB.prepare("SELECT id FROM publish_jobs WHERE status IN ('waiting', 'building') AND op_seq <= ? LIMIT 1").bind(applied).all<{ id: string }>();
    try {
      if (jobs.length > 0 && !(await this.buildAndSwitch(runnerId, applied))) {
        // The next run reads the site afresh, so a change made meanwhile is in it, and draws only what is left.
        await this.ctx.storage.setAlarm(Date.now());
        return;
      }
      this.tellWaiting();
      // Clean-up reads every kept site version, and a job that came during the build does not wait for it: the last run does it.
      if (!(await this.hasLaterJob())) {
        // Do not put the next edit behind a scan of publication history or
        // path holds. A new wake always preempts this quiet-time alarm.
        if ((jobs.length || this.candidate()) && this.ctx.storage.kv.get<Activation>(ACTIVATION_KEY)?.bulk) {
          if (!this.isAskedToRun) await this.ctx.storage.setAlarm(Date.now() + MINUTE_MS);
        } else await this.cleanUp(runnerId);
      }
    } catch (error) {
      if (error instanceof LeaseLost) return;
      await this.recordFailure(error);
      this.tellWaiting();
      return;
    }
    // Jobs that arrived while this run was building or cleaning up get their own run straight away.
    // A group stopped short of its end by a newer hold waits for that hold's release job, not a timer.
    if (!(inGroup && !more) && (await this.hasLaterJob())) await this.ctx.storage.setAlarm(Date.now());
    else if (!this.isAskedToRun) await this.drawCandidate(runnerId);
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
    this.check(runnerId);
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

  /** When the video services that pages embed last changed, so an unrelated edit never moves the policy's date. */
  private videosDate({ youtube, vimeo }: VideoServices, builtAt: string, isForVisitors = true): string | undefined {
    const seen = this.ctx.storage.kv.get<SeenVideos>(VIDEOS_KEY) ?? { youtube: false, vimeo: false };
    if (seen.youtube === youtube && seen.vimeo === vimeo) return seen.changedAt;
    if (isForVisitors) this.ctx.storage.kv.put<SeenVideos>(VIDEOS_KEY, { youtube, vimeo, changedAt: builtAt });
    return builtAt;
  }

  /** What builds have drawn. Made when a run needs it: the first one makes its tables. */
  private drawn(): DrawnFiles {
    return new DrawnFiles(this.ctx.storage.sql);
  }

  /** Answers false when the run was over before every page was drawn; nothing went live then. */
  private async buildAndSwitch(runnerId: string, applied: number): Promise<boolean> {
    const db = this.env.DB;
    const now = nowIso();
    await db.prepare("UPDATE publish_jobs SET status = 'building', lease_until = ?, updated_at = ? WHERE status IN ('waiting','building') AND op_seq <= ?").bind(new Date(Date.now() + PUBLISH.jobLeaseMs).toISOString(), now, applied).run();
    const over = Date.now() + PUBLISH.drawMs;
    for (let attempt = 1; attempt <= SWITCH_ATTEMPTS; attempt++) {
      this.enter(runnerId, "building");
      const { pointer, etag } = await this.readPointer();
      const versionId = randomId();
      // Taken before the read, so an erase that lands between the two counts as later than this version.
      const startedAt = nowIso();
      const read = readContent(this.env);
      const styleOnly = await designOnly(db, pointer, applied);
      const change = styleOnly ? null : await increment(this.env, pointer, applied, read);
      const shared = styleOnly || !!change;
      // A retry may have applied all operations before it stopped. Reconcile even
      // at the same watermark, but never scan entries for a design or idle alarm.
      const remainder = shared ? undefined : await bulkRemainder(db, applied);
      const reader = await stageReader(this.env, applied, () => Date.now() >= over);
      if (reader === null) return false;
      const source = shared ? null : await readBuildSource(this.env, null, remainder);
      const input = source?.input ?? change?.after ?? await designInput(this.env, pointer, applied);
      await db
        .prepare("INSERT INTO site_versions (id, generation, list_key, build_input_key, applied_seq, status, started_at, fonts_json, theme) VALUES (?, ?, ?, ?, ?, 'building', ?, ?, ?)")
        .bind(versionId, pointer.generation + 1, versionListKey(versionId), buildInputKey(versionId), input.appliedSeq, startedAt, JSON.stringify(fontsInUse(input.fonts ?? [], input.settings.appearance).map((font) => font.id)), input.settings.appearance.theme)
        .run();
      const drawn = this.drawn();
      const checkRunner = () => this.check(runnerId);
      // The first build with this memory still knows what the live version stored.
      const listed = new Set(source && drawn.isEmpty() && pointer.versionId ? listedKeys((await readVersionList(this.env, pointer.versionId)) ?? NOTHING_LISTED) : []);
      const objects = objectStore(this.env, (hash) => this.objectName(hash), (key) => drawn.isStored(key) || listed.has(key));
      const isOver = () => Date.now() >= over;
      // Full rebuilds of small sites retain a static fallback. Ordinary edits
      // and design switches reuse the content snapshot in either case.
      const delivery = remainder || input.entries.length >= PUBLISH.routeFilePaths ? "hybrid" : "static";
      let site = source ? await drawSite({ source, delivery, loadAsset: assetLoader(this.env), memory: drawn, objects, checkRunner, isOver, videosChangedAt: (videos) => this.videosDate(videos, input.builtAt) }) : null;
      const put = async (value: object) => {
        const key = await objects.put(new TextEncoder().encode(JSON.stringify(value)), "application/json");
        checkRunner();
        return key;
      };
      if (remainder && site?.content && site.design) {
        const catalog = site.content.catalog;
        if (catalog) {
          catalog.bulk = true;
          catalog.indexed = true;
        }
        if (!catalog) site = null;
        else {
          site.design.changes = catalog;
          site.design.directory = await put(catalog);
          site.content.catalog = catalog;
          site.content.context = catalog.updated ?? site.content.context;
        }
      }
      // The reader already serves this revision. Archive the exact presentation at
      // the applied watermark without rebuilding a validated, immutable asset set.
      const previous = change?.design ?? (styleOnly && pointer.versionId ? await readStoredDesign(this.env, pointer.versionId) : undefined);
      const reuse = previous && assetInputs(previous.input) === assetInputs(presentation(input));
      const prepared = shared && !reuse ? this.ctx.storage.kv.get<PreparedDesign>(DESIGN_KEY) : undefined;
      const ready = await preparedFor(prepared, input, drawn);
      const design = source ? null : reuse ? { ...previous, input: presentation(input) }
        : ready ?? await prepareDesign(this.env, input, drawn, objects, checkRunner, isOver);
      if (design && pointer.contentId) {
        if (change) {
          design.changes = change.index.catalog?.indexed ? change.index.catalog : await patch(change, read, put);
          design.directory = (!change.ids.length || design.changes.indexed) && change.directory ? change.directory : await put(design.changes);
          if (change.index.catalog?.indexed) {
            await db.prepare(`INSERT OR IGNORE INTO site_version_publications(version_id,publication_id)
              SELECT ?,json_extract(value_json,'$') FROM published_state WHERE key IN (SELECT 'entry:'||value FROM json_each(?))`)
              .bind(versionId, JSON.stringify(change.ids)).run();
          } else await recordPublications(db, versionId, input.entries.map((entry) => entry.publicationId));
        } else if (pointer.versionId) {
          design.changes = previous?.changes;
          design.directory = previous?.directory;
        }
        const checked = ready && styleOnly && prepared?.validated && prepared.validated === await validationKey(pointer, input);
        if (!reuse && !checked) {
          if (!design.changes && design.directory) design.changes = await directory(this.env, design.directory);
          await validateDesign(this.env, pointer.contentId, design);
        }
        checkRunner();
        await storeDesign(this.env, versionId, pointer.contentId, design);
      } else if (site) {
        if (remainder)
          await db
            .prepare(
              "INSERT INTO publication_intervals(root_id,entry_id,publication_id,from_seq) SELECT ?, substr(key,7), json_extract(value_json,'$'), ? FROM published_state WHERE key >= 'entry:' AND key < 'entry;'",
            )
            .bind(versionId, applied)
            .run();
        await recordPublications(db, versionId, input.entries.map((entry) => entry.publicationId));
        checkRunner();
        await storeVersion(this.env, versionId, input, site, objects, drawn, checkRunner);
        drawn.keepOnly(new Set(input.entries.map((entry) => entry.publicationId)));
      } else {
        await db.prepare("DELETE FROM site_versions WHERE id = ? AND status = 'building'").bind(versionId).run();
        return false;
      }
      this.enter(runnerId, "switching");
      const next: LivePointer = { contentId: shared ? pointer.contentId : versionId, appliedSeq: input.appliedSeq, onDemand: shared || delivery === "hybrid", generation: pointer.generation + 1, versionId, activationId: randomId(), adminPath: input.adminPath, origin: input.origin, drawnBy: RENDERER_REVISION };
      const activation: Activation = { reader, versionId, generation: next.generation, appliedSeq: input.appliedSeq,
        ...(change?.ids.length ? { edits: { root: pointer.contentId!, ids: change.ids } } : {}),
        bulk: !!(design?.changes?.bulk || site?.design?.changes?.bulk),
        secondary: false };
      // Kept before the write, so a stop right after it does not make the next run build and switch once more.
      this.ctx.storage.kv.put<Switching>(SWITCHING_KEY, { ...activation, activationId: next.activationId });
      if (!(await this.writePointer(runnerId, next, etag))) {
        await db.prepare("UPDATE site_versions SET status = 'failed', error = 'The live site changed during the build.' WHERE id = ?").bind(versionId).run();
        continue;
      }
      this.recordActivation(activation);
      this.ctx.storage.kv.delete("post-collection-progress");
      if (shared) this.ctx.storage.kv.delete(CANDIDATE_KEY);
      await this.markLive(activation);
      // The summary is written once the version is live, so Site versions never has to work it out
      // on a page load; a failure here leaves it null and the list fills it in on its next load.
      await fillSummaries(this.env.DB, [{ id: versionId, generation: next.generation, applied_seq: input.appliedSeq, status: "live", summary: null }]).catch((error) => console.error("Site version summary failed", error));
      return true;
    }
    throw new Error("The live site kept changing during the build.");
  }

  /**
   * Makes `next` the live pointer. Answers false when another version went live since the build read the pointer.
   * An error does not say whether R2 made the write, so what it holds decides: with `next` there the switch is made,
   * whatever the answer was, and with the pointer unchanged the write is sent again. A write that arrives late finds
   * another ETag and changes nothing.
   */
  private async writePointer(runnerId: string, next: LivePointer, etag: string | null): Promise<boolean> {
    for (let write = 1; ; write++) {
      let failure: unknown;
      try {
        if (await this.env.MEDIA.put(POINTER_KEY, JSON.stringify(next), { httpMetadata: { contentType: "application/json" }, ...(etag ? { onlyIf: { etagMatches: etag } } : {}) })) return true;
      } catch (error) {
        failure = error;
      }
      const stored = await this.readPointer();
      if (stored.pointer.activationId === next.activationId) return true;
      if (stored.etag !== etag) return false;
      if (write === POINTER_WRITES) throw failure ?? new Error("The live pointer could not be written.");
      const pauseMs = POINTER_WRITE_PAUSE_MS * 2 ** (write - 1) * (1 + Math.random() / 2);
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
      this.check(runnerId);
    }
  }

  /** Two storage writes with nothing awaited between them are one transaction. */
  private recordActivation(activation: Activation): void {
    this.ctx.storage.kv.put<Activation>(ACTIVATION_KEY, activation);
    this.ctx.storage.kv.delete(SWITCHING_KEY);
  }

  // Only changed entries open or close intervals. A retained design in the
  // middle of an interval still needs its copy after the first version expires.
  private publicationChanges({ edits, appliedSeq, versionId }: Activation) {
    if (!edits) return [];
    const db = this.env.DB;
    return [
      db.prepare(`UPDATE publication_intervals SET until_seq = ? WHERE root_id = ?
        AND entry_id IN (SELECT value FROM json_each(?)) AND until_seq IS NULL AND from_seq < ?`)
        .bind(appliedSeq, edits.root, JSON.stringify(edits.ids), appliedSeq),
      db.prepare(`INSERT OR IGNORE INTO publication_intervals(root_id, entry_id, publication_id, from_seq)
        SELECT ?, p.entry_id, p.id, ? FROM site_version_publications r JOIN entry_publications p ON p.id = r.publication_id WHERE r.version_id = ?`)
        .bind(edits.root, appliedSeq, versionId),
    ];
  }

  /** Brings D1 in line with the activation this object recorded. Safe to repeat. */
  private async markLive(activation: Activation): Promise<void> {
    const db = this.env.DB;
    const now = nowIso();
    await db.batch([
      ...activateReader(db, activation.reader),
      ...this.publicationChanges(activation),
      db.prepare("UPDATE site_versions SET status = 'replaced' WHERE status = 'live' AND id != ?").bind(activation.versionId),
      db.prepare("UPDATE site_versions SET status = 'live', secondary_pending = ?, generation = ?, live_at = COALESCE(live_at, ?), error = NULL WHERE id = ?").bind(activation.secondary ? 1 : 0, activation.generation, now, activation.versionId),
      db.prepare("UPDATE publish_jobs SET status = 'done', activated_version_id = ?, lease_until = NULL, error = NULL, updated_at = ? WHERE status IN ('waiting', 'building') AND op_seq <= ?").bind(activation.versionId, now, activation.appliedSeq),
    ]);
    if (activation.secondary) this.ctx.waitUntil(this.env.PUBLISH_QUEUE.send({ jobId: activation.versionId, secondary: true })
      .catch(() => console.warn("Discovery files pending. Cron will retry.")));
  }

  /**
   * If D1 failed after a switch, the recorded activation is replayed into D1 on the next run. If the run stopped before
   * it knew whether its switch was made, the pointer says so.
   */
  private async reconcileActivation(): Promise<void> {
    const switching = this.ctx.storage.kv.get<Switching>(SWITCHING_KEY);
    if (switching) {
      if ((await this.readPointer()).pointer.activationId === switching.activationId) this.recordActivation(switching);
      else this.ctx.storage.kv.delete(SWITCHING_KEY);
    }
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
        .prepare(`UPDATE publish_jobs SET attempts = attempts + 1, error = ?, lease_until = NULL, status = CASE WHEN attempts + 1 >= CASE WHEN ${IS_REDRAW_SQL} THEN ? ELSE ? END THEN 'failed' ELSE 'waiting' END, updated_at = ? WHERE status IN ('waiting', 'building')`)
        .bind(message.slice(0, 500), PUBLISH.redrawAttempts, PUBLISH.maxAttempts, now),
    ]);
    // A job that came during this run has no attempts yet; it still waits, since the build it needs just failed.
    const waiting = await db.prepare("SELECT MIN(attempts) AS attempts FROM publish_jobs WHERE status = 'waiting'").first<{ attempts: number | null }>();
    if (waiting && waiting.attempts !== null) await this.ctx.storage.setAlarm(Date.now() + retryAfterMs(waiting.attempts));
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
    // Keep roots referenced by surviving overlays. Delete overlays first so
    // even a partial pass cannot leave a release without its content.
    const { results } = await this.env.DB.prepare(`WITH ranked AS (
        SELECT id,status,started_at,content_id,row_number() OVER (ORDER BY started_at DESC,id DESC) n
          FROM site_versions WHERE status IN ('live','replaced')
      ), retained AS (
        SELECT id,content_id FROM ranked WHERE status='live' OR id IN (${AWAITED_VERSIONS_SQL})
          OR (started_at >= coalesce((SELECT value FROM site_state WHERE key=?),'') AND (n<=? OR started_at>=?))
      )
      SELECT id FROM ranked WHERE status='replaced'
      AND id NOT IN (SELECT id FROM retained)
      AND id NOT IN (SELECT content_id FROM retained WHERE content_id IS NOT NULL)
      ORDER BY content_id IS NULL,started_at,id LIMIT 128`)
      .bind(LAST_ERASE_KEY, KEEP.siteVersions, isoBefore(KEEP.siteVersionDays * DAY_MS)).all<{id:string}>();
    return results.map(row=>row.id);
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
    const [, , , left] = await this.env.DB.batch<{ id: string }>([
      this.env.DB.prepare(`DELETE FROM site_versions WHERE id IN (SELECT value FROM json_each(?)) AND status = 'replaced' AND id NOT IN (${AWAITED_VERSIONS_SQL}) AND id NOT IN (SELECT content_id FROM site_versions WHERE content_id IS NOT NULL AND id IN (${AWAITED_VERSIONS_SQL}))`).bind(JSON.stringify(dropped)),
      this.env.DB.prepare("DELETE FROM site_version_publications WHERE version_id IN (SELECT value FROM json_each(?)) AND version_id NOT IN (SELECT id FROM site_versions)").bind(asked),
      this.env.DB.prepare("DELETE FROM publication_intervals WHERE root_id IN (SELECT value FROM json_each(?)) AND root_id NOT IN (SELECT id FROM site_versions)").bind(asked),
      this.env.DB.prepare("SELECT id FROM site_versions WHERE id IN (SELECT value FROM json_each(?))").bind(asked),
    ]);
    const stays = new Set((left?.results ?? []).map((row) => row.id));
    const gone = ids.filter((id) => !stays.has(id));
    // What is left is recorded after every batch, so a run that stops goes on from there.
    while (gone.length > 0) {
      const batch = gone.splice(0, VERSION_DELETE_BATCH);
      this.check(runnerId);
      await this.env.MEDIA.delete(batch.flatMap((id) => [versionListKey(id), buildInputKey(id), secondaryKey(id)]));
      for (const id of batch) this.ctx.storage.kv.delete(`${SILENT_ADDRESSES_PREFIX}${id}`);
      this.ctx.storage.kv.put(DROPPED_VERSIONS_KEY, gone);
    }
    this.ctx.storage.kv.delete(DROPPED_VERSIONS_KEY);
  }

  /**
   * What runs after every build stays small however many site versions are kept. Only the sweep, once a day, and an address
   * that may have come free read the list of every kept version.
   */
  private async cleanUp(runnerId: string): Promise<void> {
    this.enter(runnerId, "cleaning");
    // A large restore can take hundreds of retirement batches. Run the
    // history and path-hold sweep only once after the last slice.
    if (await retireReaders(this.env.DB)) {
      if (!this.isAskedToRun) await this.ctx.storage.setAlarm(Date.now() + 1000);
      return;
    }
    await this.deleteVersions(runnerId, await this.outdatedVersions());
    await this.settleAbandonedVersions(runnerId);
    await this.prunePublications(runnerId);
    await this.deleteRemovedFonts(runnerId);
    await this.deleteRemovedThemeVersions(runnerId);
    const isSweepDue = Date.now() - (this.ctx.storage.kv.get<number>(SWEPT_KEY) ?? 0) >= PUBLISH.sweepEveryMs;
    const unheld = await this.unheldAddresses(runnerId);
    const known = new Set(this.ctx.storage.kv.get<string[]>(REDIRECTING_KEY));
    if (!isSweepDue && unheld.every((path) => known.has(path))) return;
    const inUse = await this.readKeptVersions(runnerId, new Set(unheld));
    // A run that has not read every version yet lets go of none, and the next one reads on.
    if (inUse.knowsEveryAddress) await this.releaseAddresses(runnerId, unheld, inUse.redirected);
    if (isSweepDue && (await this.sweepObjects(runnerId, inUse.objects))) this.ctx.storage.kv.put(SWEPT_KEY, Date.now());
  }

  private async *keptVersions() {
    let cursor = "";
    for (;;) {
      const rows = await this.env.DB.prepare("SELECT id,content_id FROM site_versions WHERE status IN ('live','replaced') AND id>? ORDER BY id LIMIT 64")
        .bind(cursor).all<{id:string;content_id:string|null}>();
      yield* rows.results;
      if (rows.results.length < 64) return;
      cursor = rows.results.at(-1)!.id;
    }
  }

  /** The objects the kept site versions list, and the addresses that redirect in one of them. */
  private async readKeptVersions(runnerId: string, candidates: Set<string>): Promise<{ objects: SweepMarks; redirected: Set<string>; knowsEveryAddress: boolean }> {
    const objects = new SweepMarks(this.ctx.storage.sql, () => this.check(runnerId));
    const redirected = new Set<string>();
    let silentReads = 0;
    let knowsEveryAddress = true;
    // Content roots are kept for as long as an overlay references them. Only
    // the overlay's new assets can differ, so scan each route tree once.
    for await (const {id:versionId,content_id} of this.keptVersions()) {
      if (content_id) {
        const stored = await this.env.MEDIA.get(versionListKey(versionId));
        if (!stored) throw new Error("An appearance release is missing during cleanup.");
        const { design } = await stored.json<{ design: import("./snapshot").Design }>();
        for (const asset of Object.values(design.assets)) objects.add(asset.key);
        if (design.directory) {
          objects.add(design.directory);
          design.changes = await directory(this.env, design.directory);
        }
        for (const key of catalogKeys(design.changes)) objects.add(key);
        if (design.changes?.updated) {
          objects.add(design.changes.updated);
          if (candidates.size) {
            const context = await readContent(this.env)<import("./snapshot").ContentContext>(design.changes.updated);
            for (const path of Object.values(context.aliases ?? {}).flat()) if (candidates.has(path)) redirected.add(path);
          }
        }
        this.check(runnerId);
        continue;
      }
      const list: VersionList | null = await readVersionList(this.env, versionId);
      this.check(runnerId);
      const silentKey = `${SILENT_ADDRESSES_PREFIX}${versionId}`;
      let silent = this.ctx.storage.kv.get<string[]>(silentKey);
      if (!silent && silentReads++ < SILENT_ADDRESS_READS_PER_RUN) {
        const input = await (await this.env.MEDIA.get(buildInputKey(versionId)))?.json<BuildInput>();
        this.check(runnerId);
        silent = (input?.redirects ?? []).map((redirect) => redirect.from).filter((path) => !list?.redirects[path]);
        this.ctx.storage.kv.put(silentKey, silent);
      }
      if (silent) {
        for (const path of silent) if (candidates.has(path)) redirected.add(path);
      } else knowsEveryAddress = false;
      if (!list) continue;
      for (const key of listedKeys(list)) objects.add(key);
      for (const path of Object.keys(list.redirects)) if (candidates.has(path)) redirected.add(path);
    }
    return { objects, redirected, knowsEveryAddress };
  }

  /**
   * Mark and sweep: an object no kept site version lists is deleted once it was stored more than 30 days ago. Each deletion
   * is recorded here before it is sent and settled when R2 answers. Answers false when some are left for the next run.
   */
  private async sweepObjects(runnerId: string, marked: SweepMarks): Promise<boolean> {
    const cutoff = Date.now() - OBJECT_GRACE_MS;
    let deletions = 0;
    let cursor: string | undefined;
    do {
      const page = await this.env.MEDIA.list({ prefix: OBJECT_PREFIX, cursor, limit: CLEANUP_LIST_PAGE });
      for (const object of page.objects) {
        if (marked.has(object.key) || object.uploaded.getTime() > cutoff) continue;
        if (deletions++ >= CLEANUP_DELETES_PER_RUN) return false;
        this.check(runnerId);
        await this.deleteObject(object.key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return true;
  }

  /**
   * Deletes the files of removed fonts that no kept site version draws (site_versions.fonts_json lists
   * the uploaded fonts its heading and body fonts used), so Make live always finds them. A version recorded before site_versions.fonts_json existed has
   * NULL there and keeps every removed font until it is no longer kept. The row goes once its files do.
   */
  private async deleteRemovedFonts(runnerId: string): Promise<void> {
    const { results } = await this.env.DB.prepare(
      `SELECT r.id, r.styles_json FROM removed_fonts r
       WHERE NOT EXISTS (
         SELECT 1 FROM site_versions v WHERE v.status IN ('live','replaced')
           AND (v.fonts_json IS NULL OR EXISTS (SELECT 1 FROM json_each(v.fonts_json) used WHERE used.value = r.id))
       )
       LIMIT ?`,
    )
      .bind(CLEANUP_DELETES_PER_RUN)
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
  private async deleteRemovedThemeVersions(runnerId: string): Promise<void> {
    const { results } = await this.env.DB.prepare(
      `SELECT r.id, r.theme_id FROM removed_theme_versions r
       WHERE NOT EXISTS (
         SELECT 1 FROM site_versions v WHERE v.status IN ('live','replaced')
           AND (v.theme IS NULL OR v.theme = 'uploaded-' || r.theme_id || '-' || r.id)
       )
       LIMIT ?`,
    )
      .bind(CLEANUP_DELETES_PER_RUN)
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
  private async recordOlderVersions(runnerId: string): Promise<void> {
    const { results } = await this.env.DB.prepare("SELECT id FROM site_versions WHERE publications_recorded = 0 AND status IN ('live','replaced') LIMIT 32").all<{ id: string }>();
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
  private async prunePublications(runnerId: string): Promise<void> {
    await this.recordOlderVersions(runnerId);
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
           AND NOT EXISTS (SELECT 1 FROM published_state s WHERE s.key = 'entry:' || p.entry_id AND json_extract(s.value_json, '$') = p.id)
           AND NOT EXISTS (SELECT 1 FROM published_state s WHERE s.key >= 'schedule:' AND s.key < 'schedule;' AND json_extract(s.value_json, '$.publicationId') = p.id)
           AND NOT EXISTS (SELECT 1 FROM site_ops o WHERE o.seq > (SELECT CAST(value_json AS INTEGER) FROM published_state WHERE key = ?) AND json_extract(o.payload_json, '$.publicationId') = p.id)
           AND NOT EXISTS (SELECT 1 FROM reader_entries r WHERE r.publication=p.id)
           AND NOT EXISTS (SELECT 1 FROM publication_intervals i JOIN site_versions v ON (v.content_id = i.root_id OR v.id = i.root_id)
             WHERE i.publication_id = p.id AND v.status IN ('live','replaced') AND v.applied_seq >= i.from_seq AND (i.until_seq IS NULL OR v.applied_seq < i.until_seq))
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

  /** The addresses held only by publications that are gone, or by nothing. */
  private async unheldAddresses(runnerId: string): Promise<string[]> {
    const cursor = this.ctx.storage.kv.get<string>(ADDRESS_CURSOR) ?? "";
    const { results } = await this.env.DB.prepare(`SELECT path FROM path_holds WHERE (${ENDED_HOLD_SQL}) AND path>?1
      UNION SELECT path FROM path_owners WHERE (${UNHELD_OWNER_SQL}) AND path>?1 ORDER BY path LIMIT ?2`)
      .bind(cursor,ADDRESS_RELEASE_BATCH).all<{path:string}>();
    this.check(runnerId);
    this.ctx.storage.kv.put(ADDRESS_CURSOR, results.length === ADDRESS_RELEASE_BATCH ? results.at(-1)!.path : "");
    return results.map(({ path }) => path);
  }

  /**
   * Lets go of the unheld addresses, so another entry can take them. An address stays its entry's while it answers as a
   * redirect: on the site now, or in a kept site version, which Make live can bring back. `redirected` has those, and the
   * old addresses such a version holds for entries that were off the site. The ones that stay are remembered, so the lists
   * are not read again for them before the next sweep.
   */
  private async releaseAddresses(runnerId: string, unheld: string[], redirected: ReadonlySet<string>): Promise<void> {
    const db = this.env.DB;
    this.ctx.storage.kv.put(REDIRECTING_KEY, unheld.filter((path) => redirected.has(path)));
    const free = unheld.filter((path) => !redirected.has(path)).slice(0, ADDRESS_RELEASE_BATCH);
    if (free.length === 0) return;
    const paths = JSON.stringify(free);
    await db.batch([
      db.prepare(`DELETE FROM path_holds WHERE path IN (SELECT value FROM json_each(?)) AND ${ENDED_HOLD_SQL}`).bind(paths),
      db.prepare(`DELETE FROM path_owners WHERE path IN (SELECT value FROM json_each(?)) AND ${UNHELD_OWNER_SQL}`).bind(paths),
    ]);
    this.check(runnerId);
  }

  private async deleteObject(key: string): Promise<void> {
    // Forgotten first, so a run that stops in between leaves no page that lists a deleted object.
    this.drawn().forgetKey(key);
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
