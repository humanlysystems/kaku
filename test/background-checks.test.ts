// The work after a comment or contact message is stored: the kaku-checks queue, the cron's
// re-checks and the owner emails, and how a comment that passed its checks goes up.

import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runChecks } from "../src/checks/run";
import type { CheckInput } from "../src/checks/types";
import { recheckUnchecked } from "../src/cron";
import { readSettings, type SettingsGroups, writeSettingsStatement, DEFAULT_SETTINGS } from "../src/db/settings";
import { notifiedKey } from "../src/db/site-state";
import { checkComment, commentsChange, NO_SENDER } from "../src/forms/checks";
import { type ChecksQueueMessage, handleChecksBatch, queueChecks } from "../src/forms/checks-queue";
import { notifyNewMessages, notifyWaitingComments } from "../src/forms/notify";
import { call, postForm, publishEntry, settleSite, signedInAs } from "./helpers";

const MINUTE = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

async function setGroup<G extends "integrations" | "email" | "reading">(group: G, patch: Partial<SettingsGroups[G]>): Promise<void> {
  const current = await readSettings(env.DB, group);
  await writeSettingsStatement(env.DB, group, { ...current, ...patch } as SettingsGroups[G], null).run();
}

const checksOff = () => setGroup("integrations", { aiSpam: { comments: false, messages: false }, akismet: { comments: false, messages: false } });

async function useClaude(cookie: string): Promise<void> {
  expect((await call("/ctrl/api/integrations/ai/claude", { method: "PUT", body: { key: "sk-ant-test-key", model: "claude-haiku-5-5" }, cookie })).status).toBe(200);
  expect((await call("/ctrl/api/integrations/ai/use", { body: { provider: "claude" }, cookie })).status).toBe(200);
}

/** Leaves Claude chosen but without its settings, so the AI check fails. */
async function breakAi(): Promise<void> {
  await env.DB.prepare("DELETE FROM integration_keys WHERE name = 'ai:claude'").run();
}

async function useAkismet(cookie: string, on: { comments: boolean; messages: boolean }): Promise<void> {
  expect((await call("/ctrl/api/integrations/akismet", { method: "PUT", body: { key: "akismet-test-key", ...on }, cookie })).status).toBe(200);
}

/** A queue batch as the runtime hands it over, recording what was acknowledged and retried. */
function fakeBatch(bodies: ChecksQueueMessage[]) {
  const acked: number[] = [];
  const retried: number[] = [];
  const messages = bodies.map((body, index) => ({ id: String(index), timestamp: new Date(), body, attempts: 1, ack: () => acked.push(index), retry: () => retried.push(index) }));
  const batch = { queue: "kaku-checks", messages, ackAll: () => undefined, retryAll: () => undefined } as unknown as MessageBatch<ChecksQueueMessage>;
  return { batch, acked, retried };
}

async function insertMessage(fields: { body?: string; createdAt?: string; status?: string; checkingUntil?: string | null } = {}): Promise<string> {
  const id = crypto.randomUUID().replaceAll("-", "");
  await env.DB.prepare("INSERT INTO messages (id, name, email, email_hash, body, status, created_at, ip_hash, checking_until) VALUES (?, 'Sender', 'sender@mail.example', 'h', ?, ?, ?, 'ip', ?)")
    .bind(id, fields.body ?? "Hello there.", fields.status ?? "new", fields.createdAt ?? new Date().toISOString(), fields.checkingUntil ?? null)
    .run();
  return id;
}

async function insertComment(entryId: string, fields: { name?: string; body?: string; createdAt?: string; checkingUntil?: string | null } = {}): Promise<string> {
  const id = crypto.randomUUID().replaceAll("-", "");
  await env.DB.prepare("INSERT INTO comments (id, entry_id, depth, name, body, status, created_at, ip_hash, checking_until) VALUES (?, ?, 0, ?, ?, 'waiting', ?, 'ip', ?)")
    .bind(id, entryId, fields.name ?? "Reader", fields.body ?? "Nice post", fields.createdAt ?? new Date().toISOString(), fields.checkingUntil ?? null)
    .run();
  return id;
}

const messageRow = (id: string) => env.DB.prepare("SELECT status, spam_score, checking_until FROM messages WHERE id = ?").bind(id).first<{ status: string; spam_score: number | null; checking_until: string | null }>();
const commentRow = (id: string) => env.DB.prepare("SELECT status, spam_score, checking_until FROM comments WHERE id = ?").bind(id).first<{ status: string; spam_score: number | null; checking_until: string | null }>();
const mailCount = async (kind: string) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = ?").bind(kind).first<{ n: number }>())?.n ?? 0;
const ownerCount = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND disabled_at IS NULL").first<{ n: number }>())?.n ?? 0;

async function waitFor(check: () => Promise<boolean>): Promise<boolean> {
  for (let attempt = 0; attempt < 250; attempt++) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("checks queue", () => {
  it("runs a contact message's spam check from the kaku-checks queue, not the request", async () => {
    const owner = await signedInAs("queue-owner@site.example", "owner");
    await useClaude(owner);
    await setGroup("integrations", { aiSpam: { comments: false, messages: true } });
    await setGroup("email", { ...DEFAULT_SETTINGS.email, contactForm: true, translateMessages: false });
    const sent = await postForm("/_kaku/forms/contact", { name: "Pill Seller", email: "pills@mail.example", body: "BUY CHEAP PILLS", website: "", "cf-turnstile-response": "token" });
    expect(sent.headers.get("Location")).toBe("/contact?message=sent#message-sent");
    const moved = await waitFor(async () => (await env.DB.prepare("SELECT status FROM messages WHERE email = 'pills@mail.example'").first<{ status: string }>())?.status === "spam");
    expect(moved).toBe(true);
    await checksOff();
  });

  it("sends the owner email as its own task, so a failing provider never holds it up", async () => {
    const owner = await signedInAs("queue-notify@site.example", "owner");
    await useClaude(owner);
    await setGroup("integrations", { aiSpam: { comments: false, messages: true } });
    await breakAi();
    await env.DB.prepare("DELETE FROM site_state WHERE key = ?").bind(notifiedKey("contact_message")).run();
    const id = await insertMessage();
    const before = await mailCount("contact_message");
    const { batch, acked, retried } = fakeBatch([{ task: "check_message", id, sender: { ip: "203.0.114.9", userAgent: "test" }, translate: false }, { task: "notify_messages" }]);
    await handleChecksBatch(batch, env);
    expect(acked).toEqual([0, 1]);
    expect(retried).toEqual([]);
    // The check could not answer, so the message waits unchecked; the email went out anyway.
    expect(await messageRow(id)).toMatchObject({ status: "new", spam_score: null });
    expect(await mailCount("contact_message")).toBe(before + (await ownerCount()));
    await checksOff();
  });

  it("never throws when the queue refuses a send; the cron covers the item", async () => {
    const refusing = { ...env, CHECKS_QUEUE: { sendBatch: () => Promise.reject(new Error("queue down")) } } as unknown as Env;
    await expect(queueChecks(refusing, [{ task: "notify_messages" }])).resolves.toBeUndefined();
  });
});

describe("check verdicts", () => {
  const input = (name: string, ip: string): CheckInput => ({ kind: "comment", id: crypto.randomUUID(), name, email: null, body: "Nice post", ip, userAgent: "test", permalink: "https://site.example/blog/post" });

  it("skips Akismet on a re-check with no sender IP instead of counting it as failed", async () => {
    const owner = await signedInAs("akismet-skip@site.example", "owner");
    await useAkismet(owner, { comments: true, messages: false });
    await setGroup("integrations", { aiSpam: { comments: false, messages: false } });
    // Akismet alone, with no IP: nothing answered, nothing failed.
    expect(await runChecks(env, input("viagra-test-123", ""))).toEqual({ label: "unchecked", score: null });
    await useClaude(owner);
    await setGroup("integrations", { aiSpam: { comments: true, messages: false } });
    expect(await runChecks(env, input("viagra-test-123", "203.0.114.9"))).toEqual({ label: "spam", score: 0.9 });
    // Without the IP only the AI check speaks, and it finds the text clean.
    expect(await runChecks(env, input("viagra-test-123", ""))).toEqual({ label: "clean", score: 0.03 });
    await checksOff();
  });

  it("keeps a comment retryable when one check failed and another answered", async () => {
    const owner = await signedInAs("partial-check@site.example", "owner");
    const entryId = await publishEntry(owner, "post", "partial-check-post");
    await settleSite();
    await useClaude(owner);
    await useAkismet(owner, { comments: true, messages: false });
    await setGroup("integrations", { aiSpam: { comments: true, messages: false } });
    await breakAi();
    const id = await insertComment(entryId, { createdAt: ago(20 * MINUTE) });
    await checkComment(env, id, { ip: "203.0.114.9", userAgent: "test" });
    expect(await commentRow(id)).toMatchObject({ status: "waiting", spam_score: null });

    // The AI model works again: the cron's re-check finds the null score and decides.
    await useClaude(owner);
    await setGroup("reading", { comments: { ...DEFAULT_SETTINGS.reading.comments, holdFirst: "none" } });
    await recheckUnchecked(env);
    expect(await commentRow(id)).toMatchObject({ status: "approved", spam_score: 0.03, checking_until: null });
    await setGroup("reading", { comments: DEFAULT_SETTINGS.reading.comments });
    await checksOff();
  });
});

describe("cron re-checks", () => {
  it("leaves rows another run has claimed, and takes them once the claim has passed", async () => {
    const owner = await signedInAs("claim-owner@site.example", "owner");
    await useClaude(owner);
    await setGroup("integrations", { aiSpam: { comments: false, messages: true } });
    await env.DB.prepare("UPDATE messages SET spam_score = 0 WHERE spam_score IS NULL").run();
    const claimed = await insertMessage({ createdAt: ago(20 * MINUTE), checkingUntil: new Date(Date.now() + MINUTE).toISOString() });
    const lapsed = await insertMessage({ createdAt: ago(20 * MINUTE), checkingUntil: ago(MINUTE) });
    await recheckUnchecked(env);
    expect(await messageRow(claimed)).toMatchObject({ spam_score: null });
    expect(await messageRow(lapsed)).toMatchObject({ spam_score: 0.03, checking_until: null });
    await checksOff();
  });

  it("stops taking rows once its time budget is spent, and releases the rest", async () => {
    const owner = await signedInAs("budget-owner@site.example", "owner");
    await useClaude(owner);
    await setGroup("integrations", { aiSpam: { comments: false, messages: true } });
    await env.DB.prepare("UPDATE messages SET spam_score = 0 WHERE spam_score IS NULL").run();
    const ids = [await insertMessage({ createdAt: ago(30 * MINUTE) }), await insertMessage({ createdAt: ago(29 * MINUTE) }), await insertMessage({ createdAt: ago(28 * MINUTE) })];
    // The clock reads the start, then the start again before the first row, then 30 seconds on:
    // the 20-second budget is spent after one row.
    let reads = 0;
    const start = Date.now();
    await recheckUnchecked(env, () => (++reads <= 2 ? start : start + 30_000));
    const rows = await Promise.all(ids.map(messageRow));
    expect(rows.map((row) => row?.spam_score)).toEqual([0.03, null, null]);
    expect(rows.every((row) => row?.checking_until === null)).toBe(true);
    await checksOff();
  });
});

describe("owner notifications", () => {
  it("does not announce a long-waiting comment again once the outbox rows are gone", async () => {
    const owner = await signedInAs("notify-watermark@site.example", "owner");
    const entryId = await publishEntry(owner, "post", "notify-watermark-post");
    await settleSite();
    await setGroup("reading", { comments: { ...DEFAULT_SETTINGS.reading.comments, notifyOwners: true } });
    await env.DB.prepare("UPDATE comments SET status = 'spam' WHERE status = 'waiting'").run();
    await env.DB.prepare("DELETE FROM site_state WHERE key = ?").bind(notifiedKey("comments_waiting")).run();
    await insertComment(entryId, { createdAt: ago(3 * 24 * 60 * MINUTE) });
    const first = await mailCount("comments_waiting");
    await notifyWaitingComments(env, "/ctrl");
    expect(await mailCount("comments_waiting")).toBe(first + (await ownerCount()));

    // A day on, the outbox is cleaned and the hour has passed; the same comment is not news.
    await env.DB.prepare("DELETE FROM mail_outbox WHERE kind = 'comments_waiting'").run();
    await env.DB.prepare("UPDATE site_state SET value = ? WHERE key = ?").bind(ago(2 * 60 * MINUTE), notifiedKey("comments_waiting")).run();
    await notifyWaitingComments(env, "/ctrl");
    expect(await mailCount("comments_waiting")).toBe(0);
    await setGroup("reading", { comments: DEFAULT_SETTINGS.reading.comments });
  });

  it("sends once when two runs claim the same hour", async () => {
    await signedInAs("notify-race@site.example", "owner");
    await env.DB.prepare("DELETE FROM site_state WHERE key = ?").bind(notifiedKey("contact_message")).run();
    await insertMessage();
    const before = await mailCount("contact_message");
    await Promise.all([notifyNewMessages(env, "/ctrl"), notifyNewMessages(env, "/ctrl"), notifyNewMessages(env, "/ctrl")]);
    expect(await mailCount("contact_message")).toBe(before + (await ownerCount()));
  });
});

describe("comment hold and rebuilds", () => {
  const form = (entryId: string, fields: Record<string, string>) => ({ entry_id: entryId, name: "Ana", email: "ana-hold@mail.example", body: "A kind word.", website: "", "cf-turnstile-response": "token", ...fields });

  it("knows a commenter only by name and address together", async () => {
    await checksOff();
    await setGroup("reading", { comments: { ...DEFAULT_SETTINGS.reading.comments, holdFirst: "always" } });
    const owner = await signedInAs("hold-name@site.example", "owner");
    const entryId = await publishEntry(owner, "post", "hold-name-post");
    await settleSite();
    expect((await postForm("/_kaku/forms/comment", form(entryId, {}))).headers.get("Location")).toContain("comment=waiting");
    const held = await env.DB.prepare("SELECT id FROM comments WHERE entry_id = ?").bind(entryId).first<{ id: string }>();
    expect((await call(`/ctrl/api/comments/${held?.id}/approve`, { cookie: owner, body: {} })).status).toBe(200);
    // Someone else using Ana's address waits; Ana herself, in any case, goes up.
    expect((await postForm("/_kaku/forms/comment", form(entryId, { name: "Mallory" }))).headers.get("Location")).toContain("comment=waiting");
    expect((await postForm("/_kaku/forms/comment", form(entryId, { name: "  ana " }))).headers.get("Location")).toContain("comment=sent");
    await setGroup("reading", { comments: DEFAULT_SETTINGS.reading.comments });
  });

  it("records every comment change but keeps one waiting comments build", async () => {
    await settleSite();
    const ops = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM site_ops WHERE kind = 'comments'").first<{ n: number }>())?.n ?? 0;
    const waitingJobs = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs j JOIN site_ops o ON o.seq = j.op_seq WHERE j.status = 'waiting' AND o.kind = 'comments'").first<{ n: number }>())?.n ?? 0;
    const opsBefore = await ops();
    for (const entryId of ["a".repeat(32), "b".repeat(32), "c".repeat(32)]) await env.DB.batch(commentsChange(env.DB, entryId, null).statements);
    expect(await ops()).toBe(opsBefore + 3);
    expect(await waitingJobs()).toBe(1);
    // Once that build has started, the next change gets a build of its own.
    await env.DB.prepare("UPDATE publish_jobs SET status = 'building' WHERE status = 'waiting'").run();
    await env.DB.batch(commentsChange(env.DB, "d".repeat(32), null).statements);
    expect(await waitingJobs()).toBe(1);
    await env.DB.prepare("UPDATE publish_jobs SET status = 'waiting' WHERE status = 'building'").run();
    await settleSite();
  });

  it("approves a checked first comment with no hold through a recorded rebuild", async () => {
    const owner = await signedInAs("auto-approve@site.example", "owner");
    const entryId = await publishEntry(owner, "post", "auto-approve-post");
    await settleSite();
    await useClaude(owner);
    await setGroup("integrations", { aiSpam: { comments: true, messages: false } });
    await setGroup("reading", { comments: { ...DEFAULT_SETTINGS.reading.comments, holdFirst: "none" } });
    const id = await insertComment(entryId);
    await checkComment(env, id, NO_SENDER);
    expect((await commentRow(id))?.status).toBe("approved");
    expect(await env.DB.prepare("SELECT payload_json FROM site_ops WHERE kind = 'comments' ORDER BY seq DESC LIMIT 1").first<{ payload_json: string }>()).toEqual({ payload_json: JSON.stringify({ kind: "comments", entryId }) });
    await settleSite();
    expect(await (await call("/auto-approve-post")).text()).toContain("Nice post");
    await setGroup("reading", { comments: DEFAULT_SETTINGS.reading.comments });
    await checksOff();
  });
});
