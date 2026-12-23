// Starting a copy the way a browser does: the start page from Try Kaku, then its form once the bot
// check has passed. The test Turnstile answer passes every token but "fail-token" (vitest.config.ts).

import { exports } from "cloudflare:workers";
import { expect } from "vitest";

export const ORIGIN = "http://localhost:8810";
export const visit = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", "Sec-Fetch-Site": "same-site", Accept: "text/html" };

export const call = (path: string, init: RequestInit = {}) => exports.default.fetch(new Request(`${ORIGIN}${path}`, { redirect: "manual", ...init }));

/** Sends the start form as the page's script does once Turnstile gives it a token. */
export const submitStart = (ip: string, token = "pass-token", cookie?: string) =>
  call("/_playground/start", {
    method: "POST",
    headers: { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/x-www-form-urlencoded", "CF-Connecting-IP": ip, ...(cookie ? { Cookie: cookie } : {}) },
    body: new URLSearchParams({ "cf-turnstile-response": token }),
  });

/** Starts a copy and returns its cookie. */
export async function start(ip = "203.0.113.7"): Promise<string> {
  const page = await call("/start", { headers: { ...visit, "CF-Connecting-IP": ip } });
  expect(page.status).toBe(200);
  expect(page.headers.get("Set-Cookie")).toBeNull();
  const html = await page.text();
  expect(html).toContain("data-auto-start");
  expect(html).toContain('data-sitekey="1x00000000000000000000AA"');
  const answer = await submitStart(ip);
  expect(answer.status).toBe(303);
  expect(answer.headers.get("Location")).toBe("/ctrl");
  const cookie = answer.headers.get("Set-Cookie") ?? "";
  expect(cookie).toMatch(/^__Host-kaku_playground=[A-Za-z0-9_-]{43}\.[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Lax/);
  return cookie.split(";")[0]!;
}
