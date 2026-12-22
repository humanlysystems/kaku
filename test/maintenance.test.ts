import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Publisher } from "../src/publisher/publisher";
import { call, postForm, signedInAs } from "./helpers";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

describe("maintenance mode", () => {
  it("stops admin changes and public forms until an owner turns it off", async () => {
    const owner = await signedInAs("restorer@site.example", "owner");
    const editor = await signedInAs("waiting-editor@site.example", "editor");

    expect((await call("/ctrl/api/maintenance", { method: "PUT", body: { on: true }, cookie: editor })).status).toBe(403);
    expect((await call("/ctrl/api/maintenance/recovery", { method: "POST", cookie: owner })).status).toBe(409);

    const on = await call("/ctrl/api/maintenance", { method: "PUT", body: { on: true }, cookie: owner });
    expect(on.status).toBe(200);
    expect(await json<{ on: boolean }>(await call("/ctrl/api/maintenance", { cookie: editor }))).toMatchObject({ on: true });

    const refused = await call("/ctrl/api/entries", { body: { type: "post" }, cookie: editor });
    expect(refused.status).toBe(503);
    expect((await json<{ error: string }>(refused)).error).toBe("maintenance");
    expect((await call("/ctrl/api/entries", { cookie: editor })).status).toBe(200);
    expect((await postForm("/_kaku/forms/contact", { name: "A", email: "a@b.example", body: "Hi" })).status).toBe(503);

    const raised = await json<{ recoveryNumber: number }>(await call("/ctrl/api/maintenance/recovery", { method: "POST", cookie: owner }));
    expect(raised.recoveryNumber).toBeGreaterThan(0);

    expect((await call("/ctrl/api/maintenance", { method: "PUT", body: { on: false }, cookie: owner })).status).toBe(200);
    expect((await call("/ctrl/api/entries", { body: { type: "post" }, cookie: editor })).status).toBe(201);
  });
});

describe("maintenance and the Publisher", () => {
  it("answers the cheap form checks before asking whether maintenance is on", async () => {
    const owner = await signedInAs("cheap-forms@site.example", "owner");
    expect((await call("/ctrl/api/maintenance", { method: "PUT", body: { on: true }, cookie: owner })).status).toBe(200);
    try {
      expect((await call("/_kaku/forms/contact")).status).toBe(405);
      expect((await postForm("/_kaku/forms/contact", { name: "A" }, { origin: "https://elsewhere.example" })).status).toBe(403);
      expect((await postForm("/_kaku/forms/comment", {}, { raw: `body=${"a".repeat(17 * 1024)}` })).status).toBe(413);
      expect((await postForm("/_kaku/forms/comment", { name: "A" })).status).toBe(503);
    } finally {
      expect((await call("/ctrl/api/maintenance", { method: "PUT", body: { on: false }, cookie: owner })).status).toBe(200);
    }
  });

  it("stores nothing from a form or an email link whose body ends after maintenance started", async () => {
    const owner = await signedInAs("slow-forms@site.example", "owner");
    const setMaintenance = async (on: boolean) => expect((await call("/ctrl/api/maintenance", { method: "PUT", body: { on }, cookie: owner })).status).toBe(200);
    /** Starts a post whose body is held back; the answer comes once `finish` sends it. */
    const slowPost = (path: string, type: string, body: string, ip: string) => {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const answer = exports.default.fetch(`${env.SITE_ORIGIN}${path}`, { method: "POST", headers: { Origin: env.SITE_ORIGIN, "Content-Type": type, "CF-Connecting-IP": ip }, body: readable });
      const finish = async () => {
        const writer = writable.getWriter();
        await writer.write(new TextEncoder().encode(body));
        await writer.close();
        return (await answer).status;
      };
      return finish;
    };
    const form = "application/x-www-form-urlencoded";
    const held = [
      slowPost("/_kaku/forms/contact", form, "name=Slow&email=slow%40visitor.example&body=Hello&cf-turnstile-response=t", "2001:db8:f0f0:1::1"),
      slowPost("/_kaku/forms/comment", form, "name=Slow&body=Hello", "2001:db8:f0f0:2::1"),
      slowPost("/ctrl/api/account/email/confirm", "application/json", '{"token":"unknown"}', "2001:db8:f0f0:3::1"),
    ];
    await new Promise((resolve) => setTimeout(resolve, 50));
    await setMaintenance(true);
    try {
      expect(await Promise.all(held.map((finish) => finish()))).toEqual([503, 503, 503]);
    } finally {
      await setMaintenance(false);
    }
    expect(await env.DB.prepare("SELECT 1 FROM messages WHERE email = 'slow@visitor.example'").first()).toBeNull();
  });

  it("stops a run under way when maintenance goes on, and reports it as publishing until it stops", async () => {
    const owner = await signedInAs("stopping-run@site.example", "owner");
    const stub = env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));
    const check = (instance: Publisher, runnerId: string) => (instance as unknown as { check(id: string): void }).check(runnerId);
    await runInDurableObject(stub, (instance: Publisher, state) => {
      state.storage.kv.put("phase", { phase: "building", runnerId: "runner-under-way", leaseUntil: Date.now() + 60_000 });
      expect(() => check(instance, "runner-under-way")).not.toThrow();
    });
    const on = await call("/ctrl/api/maintenance", { method: "PUT", body: { on: true }, cookie: owner });
    expect(await json<{ on: boolean; publishing: boolean }>(on)).toMatchObject({ on: true, publishing: true });
    await runInDurableObject(stub, (instance: Publisher) => {
      expect(() => check(instance, "runner-under-way")).toThrow("Maintenance mode is on.");
    });
    // Stands in for the stopped runner's alarm, whose finally sets the phase back to idle.
    await runInDurableObject(stub, (_instance: Publisher, state) => state.storage.kv.put("phase", { phase: "idle", runnerId: "", leaseUntil: 0 }));
    expect(await json<{ publishing: boolean }>(await call("/ctrl/api/maintenance", { cookie: owner }))).toMatchObject({ on: true, publishing: false });
    expect((await call("/ctrl/api/maintenance", { method: "PUT", body: { on: false }, cookie: owner })).status).toBe(200);
  });
});
