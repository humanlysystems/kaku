// The encrypted store for integration secrets (AI provider keys, the Akismet key).
//
// Departs from docs/design.md: the design keeps integration keys as Worker secrets, but a Worker
// cannot write its own secrets, so a key pasted in the admin could never be saved that way. Each
// value is instead sealed with AES-256-GCM under a key derived by HKDF-SHA-256 from the HASH_SECRET
// Worker secret, with the row's name as associated data. A copy of the database alone reveals
// nothing, and a sealed value moved to another row's name fails to open. The API never returns a
// stored value; it reports only that one exists.

import type { SqlCondition } from "../db/audit";
import { KEY_CACHE_LIMIT } from "../lib/crypto";
import { nowIso } from "../lib/time";

const HKDF_INFO = new TextEncoder().encode("kaku integration keys v1");
/** HKDF's salt is optional; the input is already a high-entropy secret, so an empty salt is sound (RFC 5869, 3.1). */
const HKDF_SALT = new Uint8Array(0);
const GCM_IV_BYTES = 12;
/** Longer than any real API key or stored provider settings; refuses absurd input before encrypting. */
const MAX_SECRET_CHARS = 8_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const derivedKeys = new Map<string, Promise<CryptoKey>>();

/** The AES key for this install. Throws when HASH_SECRET is missing or short, so nothing is stored unprotected. */
function sealingKey(hashSecret: string | undefined): Promise<CryptoKey> {
  if (!hashSecret || hashSecret.length < 32) throw new Error("HASH_SECRET is missing or shorter than 32 characters");
  let key = derivedKeys.get(hashSecret);
  if (!key) {
    key = crypto.subtle
      .importKey("raw", encoder.encode(hashSecret), "HKDF", false, ["deriveKey"])
      .then((material) => crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: HKDF_INFO }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
    derivedKeys.set(hashSecret, key);
    // One install uses one secret. The playground runs many copies, each with its own, in one isolate.
    if (derivedKeys.size > KEY_CACHE_LIMIT) derivedKeys.delete(derivedKeys.keys().next().value!);
    // A derivation that fails is forgotten, so the isolate tries again on the next call instead of
    // failing every following call with the same cached rejection.
    const cached = key;
    key.catch(() => {
      if (derivedKeys.get(hashSecret) === cached) derivedKeys.delete(hashSecret);
    });
  }
  return key;
}

export interface SealedValue {
  iv: Uint8Array;
  ciphertext: Uint8Array;
}

export async function sealSecret(hashSecret: string | undefined, name: string, plaintext: string): Promise<SealedValue> {
  if (plaintext.length > MAX_SECRET_CHARS) throw new Error("Secret is too long to store");
  const iv = crypto.getRandomValues(new Uint8Array(GCM_IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(name) }, await sealingKey(hashSecret), encoder.encode(plaintext));
  return { iv, ciphertext: new Uint8Array(ciphertext) };
}

/** Opens a sealed value, or returns null when it was sealed for another name or another HASH_SECRET. */
export async function openSecret(hashSecret: string | undefined, name: string, sealed: SealedValue): Promise<string | null> {
  try {
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv, additionalData: encoder.encode(name) }, await sealingKey(hashSecret), sealed.ciphertext);
    return decoder.decode(plaintext);
  } catch (error) {
    // A wrong key or a tampered row reads as missing; the message never includes the stored bytes.
    console.error(JSON.stringify({ event: "integration_key_unreadable", name, error: error instanceof Error ? error.name : "unknown" }));
    return null;
  }
}

/** Stores a value; it goes in the batch that saves the settings that depend on it, so neither changes alone. */
export async function saveIntegrationKeyStatement(env: Env, name: string, plaintext: string): Promise<D1PreparedStatement> {
  const sealed = await sealSecret(env.HASH_SECRET, name, plaintext);
  return env.DB.prepare("INSERT INTO integration_keys (name, iv, ciphertext, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET iv = excluded.iv, ciphertext = excluded.ciphertext, updated_at = excluded.updated_at")
    .bind(name, sealed.iv, sealed.ciphertext, nowIso());
}

/** A stored value together with what identifies this copy of it: the random IV, new on every save. */
export interface HeldKey {
  value: string | null;
  /** True in SQL while the row is still the one that was read, or still absent. */
  unchanged: SqlCondition;
}

/** Reads a value for a save that relies on it staying as it is. */
export async function holdIntegrationKey(env: Env, name: string): Promise<HeldKey> {
  const row = await env.DB.prepare("SELECT iv, ciphertext, hex(iv) AS copy FROM integration_keys WHERE name = ?").bind(name).first<{ iv: ArrayBuffer | number[]; ciphertext: ArrayBuffer | number[]; copy: string }>();
  return {
    value: row ? await openSecret(env.HASH_SECRET, name, { iv: asBytes(row.iv), ciphertext: asBytes(row.ciphertext) }) : null,
    unchanged: { sql: "(SELECT hex(iv) FROM integration_keys WHERE name = ?) IS ?", bindings: [name, row?.copy ?? null] },
  };
}

export async function readIntegrationKey(env: Env, name: string): Promise<string | null> {
  return (await holdIntegrationKey(env, name)).value;
}

export const deleteIntegrationKeyStatement = (db: D1Database, name: string): D1PreparedStatement => db.prepare("DELETE FROM integration_keys WHERE name = ?").bind(name);

/** Names of every stored value, without opening any of them. */
export async function storedIntegrationKeyNames(db: D1Database): Promise<Set<string>> {
  const { results } = await db.prepare("SELECT name FROM integration_keys").all<{ name: string }>();
  return new Set(results.map((row) => row.name));
}

/** D1 returns BLOB columns as an ArrayBuffer or, in some runtimes, as an array of byte values. */
const asBytes = (value: ArrayBuffer | number[]): Uint8Array => (Array.isArray(value) ? Uint8Array.from(value) : new Uint8Array(value));
