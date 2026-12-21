// COSE public keys (RFC 9053, and the ML-DSA draft for COSE) and signature checks for the algorithms
// Kaku accepts for passkeys.
//
// Classical algorithms come first in the list sent to the browser, so authenticators and password
// managers that only know them (Proton Pass, older security keys) keep registering without trouble.
// ML-DSA follows; an authenticator that supports it but none of the classical ones still registers.

import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { type CborValue, decodeCbor } from "./cbor";
import { base64UrlEncode } from "../lib/crypto";

export const COSE_ALG = {
  ES256: -7,
  EdDSA: -8,
  RS256: -257,
  MLDSA44: -48,
  MLDSA65: -49,
  MLDSA87: -50,
} as const;

/** Order matters: authenticators take the first algorithm in this list that they support. */
export const PASSKEY_ALGORITHMS: readonly number[] = [
  COSE_ALG.ES256,
  COSE_ALG.EdDSA,
  COSE_ALG.RS256,
  COSE_ALG.MLDSA65,
  COSE_ALG.MLDSA44,
  COSE_ALG.MLDSA87,
];

const KTY = { OKP: 1, EC2: 2, RSA: 3, AKP: 7 } as const;
const ML_DSA = new Map([
  [COSE_ALG.MLDSA44 as number, ml_dsa44],
  [COSE_ALG.MLDSA65 as number, ml_dsa65],
  [COSE_ALG.MLDSA87 as number, ml_dsa87],
]);
const ML_DSA_PUBLIC_KEY_BYTES = new Map([
  [COSE_ALG.MLDSA44 as number, 1312],
  [COSE_ALG.MLDSA65 as number, 1952],
  [COSE_ALG.MLDSA87 as number, 2592],
]);

export class CoseError extends Error {}

export interface CoseKey {
  algorithm: number;
  /** The key's COSE encoding, as stored in passkeys.public_key. */
  encoded: Uint8Array;
  map: Map<CborValue, CborValue>;
}

function bytesParam(map: Map<CborValue, CborValue>, label: number): Uint8Array {
  const value = map.get(label);
  if (!(value instanceof Uint8Array)) throw new CoseError(`COSE key is missing parameter ${label}`);
  return value;
}

/** Parses a COSE key and checks that its key type, curve and sizes fit its algorithm. */
export function parseCoseKey(encoded: Uint8Array): CoseKey {
  const map = decodeCbor(encoded);
  if (!(map instanceof Map)) throw new CoseError("COSE key is not a map");
  const kty = map.get(1);
  const algorithm = map.get(3);
  if (typeof algorithm !== "number" || !PASSKEY_ALGORITHMS.includes(algorithm)) throw new CoseError("Unsupported passkey algorithm");
  if (algorithm === COSE_ALG.ES256) {
    if (kty !== KTY.EC2 || map.get(-1) !== 1) throw new CoseError("ES256 key must be EC2 on P-256");
    if (bytesParam(map, -2).byteLength !== 32 || bytesParam(map, -3).byteLength !== 32) throw new CoseError("Bad P-256 coordinates");
  } else if (algorithm === COSE_ALG.EdDSA) {
    if (kty !== KTY.OKP || map.get(-1) !== 6 || bytesParam(map, -2).byteLength !== 32) throw new CoseError("EdDSA key must be Ed25519");
  } else if (algorithm === COSE_ALG.RS256) {
    if (kty !== KTY.RSA || bytesParam(map, -1).byteLength < 256) throw new CoseError("RSA key must be at least 2048 bits");
    bytesParam(map, -2);
  } else {
    if (kty !== KTY.AKP || bytesParam(map, -1).byteLength !== ML_DSA_PUBLIC_KEY_BYTES.get(algorithm)) throw new CoseError("Bad ML-DSA key");
  }
  return { algorithm, encoded, map };
}

/** Verifies a WebAuthn signature over `message` (authenticator data followed by the client data hash). */
export async function verifySignature(key: CoseKey, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  const { algorithm, map } = key;
  if (algorithm === COSE_ALG.ES256) {
    const point = new Uint8Array(65);
    point[0] = 0x04;
    point.set(bytesParam(map, -2), 1);
    point.set(bytesParam(map, -3), 33);
    const publicKey = await crypto.subtle.importKey("raw", point, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const raw = derToRawEcdsa(signature);
    return raw !== null && crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, raw, message);
  }
  if (algorithm === COSE_ALG.EdDSA) {
    const publicKey = await crypto.subtle.importKey("raw", bytesParam(map, -2), { name: "Ed25519" }, false, ["verify"]);
    return crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, message);
  }
  if (algorithm === COSE_ALG.RS256) {
    const jwk = { kty: "RSA", n: base64UrlEncode(bytesParam(map, -1)), e: base64UrlEncode(bytesParam(map, -2)), ext: true };
    const publicKey = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    return crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, publicKey, signature, message);
  }
  const scheme = ML_DSA.get(algorithm);
  if (!scheme) return false;
  // WebAuthn uses pure ML-DSA with an empty context string.
  try {
    return scheme.verify(signature, message, bytesParam(map, -1));
  } catch {
    return false; // A malformed signature is a failed check, not a server error.
  }
}

/** Converts an ASN.1 DER ECDSA signature to the 64-byte r||s form Web Crypto expects. */
export function derToRawEcdsa(der: Uint8Array): Uint8Array | null {
  let offset = 0;
  const next = (): number | null => (offset < der.byteLength ? (der[offset++] as number) : null);
  if (next() !== 0x30) return null;
  const sequenceLength = next();
  if (sequenceLength === null || sequenceLength !== der.byteLength - 2) return null;
  const out = new Uint8Array(64);
  for (const target of [0, 32]) {
    if (next() !== 0x02) return null;
    const length = next();
    if (length === null || length < 1 || length > 33 || offset + length > der.byteLength) return null;
    let integer = der.subarray(offset, offset + length);
    offset += length;
    while (integer.byteLength > 32 && integer[0] === 0) integer = integer.subarray(1);
    if (integer.byteLength > 32) return null;
    out.set(integer, target + 32 - integer.byteLength);
  }
  return offset === der.byteLength ? out : null;
}
