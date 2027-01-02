// One visitor's copy of Kaku, whole, in one Durable Object: its database, its files, its Publisher
// and its limits. Nothing in it is shared with another copy, and deleting the object's storage
// deletes everything the visitor wrote.

import { logFailure, taskFailure } from "../../src/lib/log";
import { DurableObject } from "cloudflare:workers";
import { handleRequest } from "../../src/app";
import { createSession, SESSION_COOKIE_PAIR } from "./session";
import { MINUTE_MS } from "../../src/config";
import { runCron } from "../../src/cron";
import { ADMIN_HEADERS, PUBLIC_HEADERS, withHeaders } from "../../src/http/headers";
import { isChangeMethod } from "../../src/http/request";
import { errorResponse } from "../../src/http/respond";
import { randomToken, sha256Hex } from "../../src/lib/crypto";
import { isUnderPath, normalizePath, PathError } from "../../src/lib/paths";
import { nowIso } from "../../src/lib/time";
import { forgetPointer, livePointer } from "../../src/publisher/pointer";
import { forgetSite } from "../../src/publisher/serve";
import { ensureSchema } from "./schema";
import { withBar } from "./bar";
import { THEME_PREVIEW_SEGMENT } from "../../src/admin/preview";
import { PLAYGROUND, type PlaygroundEnv } from "./env";
import { localD1 } from "./local-d1";
import { localR2, OBJECTS_TABLE } from "./local-r2";
import { clearLimits, CopyPublisher, localServices } from "./local-services";
import { INVITES_OFF, refusal } from "./off";
import { addPeople, addSampleSite, type AdminCall } from "./seed";
import { EDITOR, OWNER } from "./sample";

/** Tells the Worker that this copy is over, so it shows the ended page instead. */
export const ENDED_HEADER = "X-Playground-Ended";
/** What Kaku sees as every visitor's address: a documentation address, so no copy holds a real one. */
const VISITOR_IP = "192.0.2.1";
const CRON_EVERY_MS = 5 * MINUTE_MS;
const BUILD_RETRY_MS = MINUTE_MS;
/** Well inside Kaku's recent sign-in window, so the session never falls out of it. */
const SIGN_IN_REFRESH_MS = MINUTE_MS;

const ENDS_AT = "endsAt";
const BUILD_AT = "buildAt";
const CRON_AT = "cronAt";
const SECRETS = "secrets";

interface CopySecrets {
  /** The copy's own HASH_SECRET. */
  hash: string;
  /** The owner's session. It never leaves the server: fetch() adds it to each request. */
  session: string;
}

/**
 * The admin API path a refusal is checked against, or null. A change (POST, PUT, DELETE) is checked
 * at any /<segment>/api/ address, not only the current admin one: a build that moves the admin can
 * finish between this check and Kaku's own reading of the address, and the public site takes no
 * changes there. A read is checked only under the current admin address, so a public page such as
 * /docs/api/... still opens; a read that slips through during a move reaches no other service,
 * because the Worker blocks those requests (index.ts).
 */
function refusalPath(method: string, path: string, adminPath: string): string | null {
  if (isUnderPath(path, `${adminPath}/api`)) return path.slice(`${adminPath}/api`.length) || "/";
  const segments = path.split("/");
  return isChangeMethod(method) && segments[2] === "api" ? `/${segments.slice(3).join("/")}` : null;
}

export class PlaygroundCopy extends DurableObject<PlaygroundEnv> {
  private readonly kv = this.ctx.storage.kv;
  private site: Env | null = null;
  private publisher: CopyPublisher | null = null;
  /** When the owner's session was last marked as freshly signed in. */
  private signedInAt = 0;
  private isBeingMade = false;

  /**
   * Makes the copy: the tables, the sample site and its first build. Leaves nothing behind when it
   * fails. Nothing else runs in the object meanwhile, so an alarm never builds a half-made copy.
   */
  async begin(): Promise<boolean> {
    this.isBeingMade = true;
    try {
      // Catch inside the object. A rejected RPC can expose the original exception
      // in the runtime's logs before the caller can handle it.
      return await this.ctx.blockConcurrencyWhile(async () => {
        try {
          await this.make();
          return true;
        } catch (error) {
          logFailure("playground_start_failed", error);
          return false;
        }
      });
    } finally {
      this.isBeingMade = false;
    }
  }

  private async make(): Promise<void> {
    // The end is set and its alarm armed first: if the runtime stops this object mid-way, which no
    // catch sees, the alarm still deletes whatever was written.
    this.kv.put(ENDS_AT, Date.now() + PLAYGROUND.lifeMs);
    await this.setNextAlarm();
    try {
      this.ctx.storage.sql.exec(OBJECTS_TABLE);
      this.kv.put<CopySecrets>(SECRETS, { hash: randomToken(), session: "" });
      const site = this.siteEnv();
      await addPeople(site.DB);
      const session = await createSession(site.DB, OWNER.id);
      await createSession(site.DB, EDITOR.id, 3);
      this.kv.put<CopySecrets>(SECRETS, { hash: site.HASH_SECRET ?? "", session });
      await addSampleSite(site.DB, this.adminCall());
      clearLimits(this.kv);
      this.kv.delete(BUILD_AT);
      await this.publisherOf(site).alarm();
      const { versionId } = await livePointer(site);
      if (!versionId) throw new Error("The sample site was not built.");
      // The visitor's 30 minutes start once the site is ready.
      const now = Date.now();
      this.kv.put(CRON_AT, now + CRON_EVERY_MS);
      this.kv.put(ENDS_AT, now + PLAYGROUND.lifeMs);
      await this.setNextAlarm();
    } catch (error) {
      await this.end();
      throw error;
    }
  }

  /** The admin's address while the copy is open, for the Try Kaku address; null once it has ended. */
  async openAdminPath(): Promise<string | null> {
    if (!this.isOpen()) return null;
    return (await livePointer(this.siteEnv())).adminPath;
  }

  private isOpen(): boolean {
    return (this.kv.get<number>(ENDS_AT) ?? 0) > Date.now();
  }

  /** Deletes the copy and everything in it. */
  async end(): Promise<void> {
    const copy = { SITE_COPY: this.ctx.id.toString() };
    forgetPointer(copy);
    forgetSite(copy);
    // With this Worker's compatibility date, deleteAll removes the tables and the alarm too.
    await this.ctx.storage.deleteAll();
    this.site = null;
    this.publisher = null;
  }

  override async fetch(incoming: Request): Promise<Response> {
    const leftMs = (this.kv.get<number>(ENDS_AT) ?? 0) - Date.now();
    if (leftMs <= 0) return new Response(null, { status: 410, headers: { [ENDED_HEADER]: "1" } });
    const site = this.siteEnv();
    try {
      const { adminPath } = await livePointer(site);
      const path = normalizePath(new URL(incoming.url).pathname);
      const apiPath = refusalPath(incoming.method, path, adminPath);
      const refused = this.tooFull(incoming) ?? (apiPath === null ? null : await refusal(incoming.method, apiPath));
      if (refused) return refused;
      const request = await this.asOwner(incoming);
      const response = await handleRequest(request, site, this.executionContext());
      if (apiPath === "/users" && isUnderPath(path, adminPath) && request.method === "GET" && response.ok) return Response.json({ ...((await response.json()) as object), invitesOff: INVITES_OFF }, { headers: response.headers });
      // The theme preview is drawn in a frame on an admin screen, which already carries the bar.
      if (path.startsWith(`${adminPath}${THEME_PREVIEW_SEGMENT}`)) return this.dressed(response, null);
      const isAdminApp = isUnderPath(path, adminPath) && !path.startsWith(`${adminPath}/preview`);
      return this.dressed(response, { leftMs, adminPath: isAdminApp ? null : adminPath });
    } catch (error) {
      if (error instanceof PathError) return new Response("Not found", { status: 404, headers: PUBLIC_HEADERS });
      return withHeaders(errorResponse(error), { ...PUBLIC_HEADERS, "Cache-Control": "no-store" });
    }
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    if ((this.kv.get<number>(ENDS_AT) ?? 0) <= now) return this.end();
    const site = this.siteEnv();
    if ((this.kv.get<number>(BUILD_AT) ?? Infinity) <= now) {
      // Cleared first, as a real alarm is while its handler runs, so the build may ask for the next one.
      this.kv.delete(BUILD_AT);
      try {
        await this.publisherOf(site).alarm();
      } catch (error) {
        logFailure("playground_build_failed", error);
        // A build that failed because the copy ended meanwhile asks for nothing: a write now would
        // bring storage back with no end left to delete it.
        if (this.isOpen()) this.kv.put(BUILD_AT, Date.now() + BUILD_RETRY_MS);
      }
    }
    if ((this.kv.get<number>(CRON_AT) ?? Infinity) <= now) {
      this.kv.put(CRON_AT, now + CRON_EVERY_MS);
      await runCron(site, now).catch((error: unknown) => logFailure("playground_cron_failed", error));
    }
    await this.setNextAlarm();
  }

  /** Points the object's one alarm at whichever comes first: a build, the five-minute run or the end. */
  private async setNextAlarm(): Promise<void> {
    const endsAt = this.kv.get<number>(ENDS_AT);
    // While the copy is being made begin() builds it itself, once.
    if (endsAt === undefined) return;
    await this.ctx.storage.setAlarm(Math.min(endsAt, this.kv.get<number>(BUILD_AT) ?? Infinity, this.kv.get<number>(CRON_AT) ?? Infinity));
  }

  private publisherOf(site: Env): CopyPublisher {
    this.publisher ??= new CopyPublisher(this.ctx as unknown as DurableObjectState, site, {
      get: () => this.kv.get<number>(BUILD_AT) ?? null,
      set: async (at) => {
        if (!this.isOpen()) return;
        this.kv.put(BUILD_AT, at);
        await this.setNextAlarm();
      },
      canRun: () => !this.isBeingMade,
    });
    return this.publisher;
  }

  /**
   * The bindings Kaku runs with in this copy. No TURNSTILE_SECRET and no AI binding: the public forms
   * stay off and no model is offered, which is how Kaku treats an install without them.
   */
  private siteEnv(): Env {
    if (this.site) return this.site;
    ensureSchema(this.ctx.storage);
    const { ASSETS, SITE_HOST, SITE_ORIGIN } = this.env;
    const site = {
      ASSETS,
      SITE_HOST,
      SITE_ORIGIN,
      SITE_COPY: this.ctx.id.toString(),
      TURNSTILE_SITE_KEY: "",
      HASH_SECRET: this.kv.get<CopySecrets>(SECRETS)?.hash,
      DB: localD1(this.ctx.storage),
      MEDIA: localR2(this.ctx.storage, ASSETS),
      ...localServices(this.kv, () => this.publisherOf(this.siteEnv()), () => this.isOpen()),
    } as unknown as Env;
    this.site = site;
    return site;
  }

  private executionContext(): Pick<ExecutionContext, "waitUntil"> {
    return { waitUntil: (work) => this.ctx.waitUntil(work.catch((error) => taskFailure("background_task_failed", error))) };
  }

  private tooFull(request: Request): Response | null {
    if (!isChangeMethod(request.method) || this.ctx.storage.sql.databaseSize < PLAYGROUND.maxBytes) return null;
    return withHeaders(Response.json({ error: "playground", message: "This playground is full, so it takes no more changes." }, { status: 413 }), ADMIN_HEADERS);
  }

  /** The request as the copy's owner sends it, without the visitor's address and cookies. */
  private async asOwner(incoming: Request): Promise<Request> {
    const { session } = this.kv.get<CopySecrets>(SECRETS) ?? { session: "" };
    const headers = new Headers(incoming.headers);
    headers.set("Cookie", SESSION_COOKIE_PAIR(session));
    headers.set("CF-Connecting-IP", VISITOR_IP);
    // Every page carries the time left, so a page is never answered with "not changed".
    if (headers.get("Accept")?.includes("text/html")) headers.delete("If-None-Match");
    // There is no sign-in to repeat, so whatever asks for a recent one (changes, export) always has it.
    // The clean-up ends a session left alone too long, and the visitor could not sign in again.
    if (Date.now() - this.signedInAt > SIGN_IN_REFRESH_MS) {
      await this.siteEnv().DB.prepare("UPDATE sessions SET authenticated_at = ?1, last_seen_at = ?1, ended_at = NULL WHERE token_hash = ?2").bind(nowIso(), await sha256Hex(session)).run();
      this.signedInAt = Date.now();
    }
    return new Request(incoming, { headers });
  }

  /** The copy's answer with Kaku's cookies dropped, and the bar on a page unless `facts` is null. */
  private dressed(response: Response, facts: Parameters<typeof withBar>[1] | null): Response {
    const isPage = response.headers.get("Content-Type")?.startsWith("text/html") && response.body !== null;
    const own = new Response(response.body, response);
    own.headers.delete("Set-Cookie");
    if (!isPage || !facts) return own;
    own.headers.delete("ETag");
    own.headers.set("Cache-Control", "no-store");
    return withBar(own, facts);
  }

  private adminCall(): AdminCall {
    const site = this.siteEnv();
    return async (method, path, body) => {
      const request = new Request(`${site.SITE_ORIGIN}/ctrl/api${path}`, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json", Origin: site.SITE_ORIGIN } });
      const response = await handleRequest(await this.asOwner(request), site, this.executionContext());
      const answer = (await response.json()) as Record<string, unknown>;
      if (!response.ok) throw new Error(`Sample site: ${method} ${path} answered ${response.status}: ${String(answer.message)}`);
      return answer;
    };
  }
}
