// Random values, hashing and constant-time comparison, all on Web Crypto.

const encoder = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

export function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** A random 16-byte id in hex, the id format for every table. */
export const randomId = (): string => bytesToHex(randomBytes(16));

/** A random secret token, base64url, for cookies and links. */
export const randomToken = (byteLength = 32): string => base64UrlEncode(randomBytes(byteLength));

/** A uniformly random decimal code of the given length, without modulo bias. */
export function randomDigits(length: number): string {
  let code = "";
  while (code.length < length) {
    const [value] = crypto.getRandomValues(new Uint8Array(1));
    // 250 is the largest multiple of 10 below 256; values above it would favour 0 to 5.
    if (value !== undefined && value < 250) code += String(value % 10);
  }
  return code;
}

export async function sha256(data: string | Uint8Array): Promise<Uint8Array> {
  const input = typeof data === "string" ? encoder.encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
}

export const sha256Hex = async (data: string | Uint8Array): Promise<string> => bytesToHex(await sha256(data));

/** Compares two strings in time that depends only on their lengths. */
export function constantTimeEqual(left: string, right: string): boolean {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.byteLength !== b.byteLength) return false;
  return crypto.subtle.timingSafeEqual(a, b);
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("Not base64url");
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const hmacKeys = new Map<string, Promise<CryptoKey>>();
/** Keys held per isolate. Map order is insertion order, so the oldest goes first. */
export const KEY_CACHE_LIMIT = 64;

/**
 * HMAC-SHA-256 in hex, keyed with the install's HASH_SECRET. Used for sign-in codes, email addresses
 * and IP addresses, whose plain SHA-256 could be reversed by trying every value.
 */
export async function keyedHash(secret: string | undefined, value: string): Promise<string> {
  if (!secret || secret.length < 32) throw new Error("HASH_SECRET is missing or shorter than 32 characters");
  let key = hmacKeys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    hmacKeys.set(secret, key);
    // One install uses one secret. The playground runs many copies, each with its own, in one isolate.
    if (hmacKeys.size > KEY_CACHE_LIMIT) hmacKeys.delete(hmacKeys.keys().next().value!);
  }
  return bytesToHex(new Uint8Array(await crypto.subtle.sign("HMAC", await key, encoder.encode(value))));
}

/** Lowercases and trims an email address, the one form stored, hashed and compared. */
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();
