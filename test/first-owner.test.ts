// The first account that the installer and the Deploy button make: an owner who signs in with an
// emailed code. This file starts with an empty users table, because each test file has its own database.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { firstOwnerSql } from "../bin/deploy-config.mjs";
import { randomId } from "../src/lib/crypto";
import { call } from "./helpers";

const makeOwner = (email: string) => {
  const userId = randomId();
  return { userId, sql: firstOwnerSql({ userId, email, auditId: randomId(), now: new Date().toISOString() }) };
};

describe("the first owner", () => {
  it("makes an owner on a site with no accounts, who is then mailed a sign-in code", async () => {
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first("n")).toBe(0);
    const { userId, sql } = makeOwner("First@Site.example");
    await env.DB.exec(sql);
    expect(await env.DB.prepare("SELECT email, role FROM users WHERE id = ?").bind(userId).first()).toEqual({ email: "first@site.example", role: "owner" });
    expect(await env.DB.prepare("SELECT action FROM audit_log WHERE target = ?").bind(userId).first("action")).toBe("create_owner");
    expect((await call("/ctrl/api/auth/code", { body: { email: "first@site.example", turnstileToken: "t" } })).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'sign_in_code' AND to_address = 'first@site.example'").first("n")).toBe(1);
  });

  it("adds nobody, and writes no audit row, once the site has an account", async () => {
    const { userId, sql } = makeOwner("second@site.example");
    await env.DB.exec(sql);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first("n")).toBe(1);
    expect(await env.DB.prepare("SELECT 1 FROM audit_log WHERE target = ?").bind(userId).first()).toBeNull();
  });

  it("refuses a value that could change the SQL", () => {
    const now = new Date().toISOString();
    expect(() => firstOwnerSql({ userId: randomId(), email: "x'@site.example", auditId: randomId(), now })).toThrow();
    expect(() => firstOwnerSql({ userId: "1'; DROP TABLE users; --", email: "ok@site.example", auditId: randomId(), now })).toThrow();
    expect(() => firstOwnerSql({ userId: randomId(), email: "ok@site.example", auditId: randomId(), now: "now" })).toThrow();
  });
});
