// Test helpers: a CBOR encoder, a software authenticator that makes real WebAuthn registrations
// and assertions with each algorithm Kaku accepts, and shortcuts for signed-in API calls.

import { env, exports } from "cloudflare:workers";
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { expect } from "vitest";
import { base64UrlDecode, base64UrlEncode, randomId, sha256, sha256Hex } from "../src/lib/crypto";
import { COSE_ALG } from "../src/auth/cose";
import { handleApi } from "../src/api/index";
import type { Publisher } from "../src/publisher/publisher";
import { plain } from "./body";

type Cbor = number | string | Uint8Array | boolean | Cbor[] | Map<Cbor, Cbor>;

function head(major: number, length: number): number[] {
  if (length < 24) return [(major << 5) | length];
  if (length < 256) return [(major << 5) | 24, length];
  if (length < 65536) return [(major << 5) | 25, length >> 8, length & 0xff];
  return [(major << 5) | 26, (length >>> 24) & 0xff, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff];
}

export function encodeCbor(value: Cbor): Uint8Array {
  const out: number[] = [];
  const write = (item: Cbor): void => {
    if (typeof item === "number") out.push(...(item >= 0 ? head(0, item) : head(1, -1 - item)));
    else if (typeof item === "boolean") out.push(item ? 0xf5 : 0xf4);
    else if (typeof item === "string") {
      const bytes = new TextEncoder().encode(item);
      out.push(...head(3, bytes.length), ...bytes);
    } else if (item instanceof Uint8Array) out.push(...head(2, item.length), ...item);
    else if (Array.isArray(item)) {
      out.push(...head(4, item.length));
      item.forEach(write);
    } else {
      out.push(...head(5, item.size));
      for (const [key, entry] of item) {
        write(key);
        write(entry);
      }
    }
  };
  write(value);
  return new Uint8Array(out);
}

function derFromRaw(raw: Uint8Array): Uint8Array {
  const integer = (bytes: Uint8Array): number[] => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    const trimmed = Array.from(bytes.subarray(start));
    if ((trimmed[0] ?? 0) & 0x80) trimmed.unshift(0);
    return [0x02, trimmed.length, ...trimmed];
  };
  const body = [...integer(raw.subarray(0, 32)), ...integer(raw.subarray(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

const ML_DSA = { [COSE_ALG.MLDSA44]: ml_dsa44, [COSE_ALG.MLDSA65]: ml_dsa65, [COSE_ALG.MLDSA87]: ml_dsa87 } as const;

export interface SoftKey {
  algorithm: number;
  coseKey: Uint8Array;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

export async function makeKey(algorithm: number): Promise<SoftKey> {
  if (algorithm === COSE_ALG.ES256) {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
    const coseKey = encodeCbor(new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, raw.subarray(1, 33)], [-3, raw.subarray(33)]]));
    return { algorithm, coseKey, sign: async (message) => derFromRaw(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message))) };
  }
  if (algorithm === COSE_ALG.EdDSA) {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
    const coseKey = encodeCbor(new Map<Cbor, Cbor>([[1, 1], [3, -8], [-1, 6], [-2, raw]]));
    return { algorithm, coseKey, sign: async (message) => new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, message)) };
  }
  if (algorithm === COSE_ALG.RS256) {
    const pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
    const coseKey = encodeCbor(new Map<Cbor, Cbor>([[1, 3], [3, -257], [-1, base64UrlDecode(jwk.n ?? "")], [-2, base64UrlDecode(jwk.e ?? "")]]));
    return { algorithm, coseKey, sign: async (message) => new Uint8Array(await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, pair.privateKey, message)) };
  }
  const scheme = ML_DSA[algorithm as keyof typeof ML_DSA];
  const keys = scheme.keygen();
  const coseKey = encodeCbor(new Map<Cbor, Cbor>([[1, 7], [3, algorithm], [-1, keys.publicKey]]));
  return { algorithm, coseKey, sign: async (message) => scheme.sign(message, keys.secretKey) };
}

export interface CeremonyOptions {
  rpId?: string;
  origin?: string;
  flags?: number;
  signCount?: number;
  type?: string;
}

const clientData = (type: string, challenge: string, origin: string) => new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

async function authData(rpId: string, flags: number, signCount: number, attested?: { credentialId: Uint8Array; coseKey: Uint8Array }): Promise<Uint8Array> {
  const parts = [...(await sha256(rpId)), flags, (signCount >>> 24) & 0xff, (signCount >> 16) & 0xff, (signCount >> 8) & 0xff, signCount & 0xff];
  if (attested) parts.push(...new Uint8Array(16), attested.credentialId.length >> 8, attested.credentialId.length & 0xff, ...attested.credentialId, ...attested.coseKey);
  return new Uint8Array(parts);
}

export async function makeRegistration(key: SoftKey, challenge: string, options: CeremonyOptions = {}) {
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const data = await authData(options.rpId ?? env.SITE_HOST, options.flags ?? 0x45, options.signCount ?? 0, { credentialId, coseKey: key.coseKey });
  const attestationObject = encodeCbor(new Map<Cbor, Cbor>([["fmt", "none"], ["attStmt", new Map()], ["authData", data]]));
  return {
    credentialId: base64UrlEncode(credentialId),
    response: { clientDataJSON: base64UrlEncode(clientData(options.type ?? "webauthn.create", challenge, options.origin ?? env.SITE_ORIGIN)), attestationObject: base64UrlEncode(attestationObject), transports: ["internal"] },
  };
}

export async function makeAssertion(key: SoftKey, credentialId: string, challenge: string, userId: string | null, options: CeremonyOptions = {}) {
  const data = await authData(options.rpId ?? env.SITE_HOST, options.flags ?? 0x05, options.signCount ?? 0);
  const client = clientData(options.type ?? "webauthn.get", challenge, options.origin ?? env.SITE_ORIGIN);
  const message = new Uint8Array([...data, ...(await sha256(client))]);
  return {
    id: credentialId,
    response: {
      clientDataJSON: base64UrlEncode(client),
      authenticatorData: base64UrlEncode(data),
      signature: base64UrlEncode(await key.sign(message)),
      userHandle: userId ? base64UrlEncode(new TextEncoder().encode(userId)) : null,
    },
  };
}

const randomHex = (): string => crypto.getRandomValues(new Uint16Array(1))[0]!.toString(16);

/** Calls the Worker on the site's own origin, with JSON (or raw bytes) and an Origin header like a browser. */
export async function call(path: string, options: { method?: string; body?: unknown; raw?: Uint8Array; contentType?: string; cookie?: string; origin?: string | null; ip?: string; cf?: { city?: string; country?: string } } = {}): Promise<Response> {
  // A fresh documentation-range /64 per call keeps per-IP limits from leaking between tests.
  const headers: Record<string, string> = { "CF-Connecting-IP": options.ip ?? `2001:db8:${randomHex()}:${randomHex()}::1` };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.raw !== undefined) headers["Content-Type"] = options.contentType ?? "application/octet-stream";
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.origin !== null) headers.Origin = options.origin ?? env.SITE_ORIGIN;
  const body = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  return exports.default.fetch(`${env.SITE_ORIGIN}${path}`, { method: options.method ?? (body === undefined ? "GET" : "POST"), headers, body, redirect: "manual", ...(options.cf ? { cf: options.cf as RequestInit["cf"] } : {}) });
}

/** The cookie pair from a Set-Cookie header, ready to send back. */
export const cookieFrom = (response: Response): string => (response.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";

export async function addUser(email: string, role: "owner" | "editor" | "author"): Promise<string> {
  const id = randomId();
  await env.DB.prepare("INSERT INTO users (id, email, name, role, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, email, "Test", role, new Date().toISOString()).run();
  return id;
}

export async function inviteToken(email: string, role: "owner" | "editor" | "author"): Promise<string> {
  const token = `tok${randomId()}`;
  await env.DB.prepare("INSERT INTO invites (id, email, role, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(randomId(), email, role, await sha256Hex(token), new Date(Date.now() + 3600_000).toISOString(), new Date().toISOString())
    .run();
  return token;
}

export async function signedInAs(email: string, role: "owner" | "editor" | "author"): Promise<string> {
  const response = await call("/ctrl/api/auth/invite", { body: { token: await inviteToken(email, role), name: "Test" } });
  expect(response.status).toBe(200);
  return cookieFrom(response);
}


/** Runs the Publisher until no job is waiting, then drops this isolate's cached pointer and lists. */
export async function settleSite(): Promise<void> {
  const { runDurableObjectAlarm } = await import("cloudflare:test");
  const { forgetPointer } = await import("../src/publisher/pointer");
  const { forgetLists } = await import("../src/publisher/serve");
  const publisher = env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));
  for (let round = 0; round < 10; round++) {
    await publisher.wake();
    await runDurableObjectAlarm(publisher);
    const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status IN ('waiting', 'building')").first<{ n: number }>();
    if (!open?.n) break;
  }
  // wake() can start a run of its own beside the alarm; when the alarm's run loses the lease to it,
  // the jobs are done but that other run may still be cleaning up. Wait until no run is under way.
  for (let wait = 0; wait < 100 && (await publisher.publishing()); wait++) await new Promise((resolve) => setTimeout(resolve, 20));
  await forgetPointer();
  forgetLists();
}

/**
 * Keeps the Publisher from starting a run until the returned function is called. A publish queue
 * message can arrive after settleSite() and start one, which matters to a test that reads what the
 * next run removes. It takes the lease a real runner takes, once no run is under way.
 */
export async function holdPublisher(): Promise<() => Promise<void>> {
  const { runInDurableObject } = await import("cloudflare:test");
  const publisher = env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));
  await runInDurableObject(publisher, async (instance: Publisher, state) => {
    while (await instance.publishing()) await new Promise((resolve) => setTimeout(resolve, 5));
    state.storage.kv.put("phase", { phase: "cleaning", runnerId: "held-by-test", leaseUntil: Date.now() + 60_000 });
  });
  return () => runInDurableObject(publisher, (_instance: Publisher, state) => state.storage.kv.put("phase", { phase: "idle", runnerId: "", leaseUntil: 0 }));
}

/** Creates, saves and publishes an entry through the admin API; returns its id. */
export async function publishEntry(cookie: string, type: "post" | "page" | "project", slug: string, extra: Record<string, unknown> = {}): Promise<string> {
  const { id } = (await (await call("/ctrl/api/entries", { body: { type }, cookie })).json()) as { id: string };
  const { entry } = (await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number } };
  const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: entry.version, title: `Title ${slug}`, slug, body_json: plain("Some words here."), ...extra } });
  expect(saved.status).toBe(200);
  const { version } = (await saved.json()) as { version: number };
  expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie, body: { version } })).status).toBe(200);
  return id;
}

/** Posts a public form the way a browser does: URL-encoded, from the site's own page. */
export async function postForm(path: string, fields: Record<string, string>, options: { origin?: string | null; ip?: string; raw?: string; fetchSite?: string } = {}): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", "CF-Connecting-IP": options.ip ?? `2001:db8:${randomHex()}:${randomHex()}::1` };
  if (options.origin !== null) headers.Origin = options.origin ?? env.SITE_ORIGIN;
  if (options.fetchSite) headers["Sec-Fetch-Site"] = options.fetchSite;
  return exports.default.fetch(`${env.SITE_ORIGIN}${path}`, { method: "POST", headers, body: options.raw ?? new URLSearchParams(fields).toString(), redirect: "manual" });
}

/**
 * Sends one admin API request and runs `between` after it has read everything and before it writes,
 * so a test decides what happens in that gap. Gives the answer's status.
 */
export async function interleaved(method: string, path: string, cookie: string, body: unknown, between: () => Promise<unknown>): Promise<number> {
  let pending = true;
  const DB = new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          if (pending) {
            pending = false;
            await between();
          }
          return target.batch(statements);
        };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
  const url = new URL(`${env.SITE_ORIGIN}/ctrl/api${path}`);
  const request = new Request(url, { method, headers: { Cookie: cookie, Origin: env.SITE_ORIGIN, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const context = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  return handleApi(request, { ...env, DB } as Env, context, url, "/ctrl", path).then(
    (response) => response.status,
    (error: { status: number }) => error.status,
  );
}
