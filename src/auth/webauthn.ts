// WebAuthn registration and sign-in checks (W3C WebAuthn Level 3, sections 7.1 and 7.2), written
// against the spec rather than a library so post-quantum keys are verified the same way as the rest.
// Attestation is "none": Kaku trusts the person who is already signed in to register, not the
// authenticator's maker, so attestation statements are not checked.

import { decodeCbor, decodeCborPrefix } from "./cbor";
import { type CoseKey, parseCoseKey, verifySignature } from "./cose";
import { base64UrlDecode, sha256 } from "../lib/crypto";

const FLAG = { userPresent: 0x01, userVerified: 0x04, attestedData: 0x40, extensions: 0x80 } as const;

export class WebAuthnError extends Error {}

export interface RelyingParty {
  /** The admin hostname, the passkeys' relying party id. */
  id: string;
  /** The one origin whose ceremonies are accepted. */
  origin: string;
}

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
}

function parseClientData(clientDataJson: Uint8Array, type: string, expectedChallenge: string, rp: RelyingParty): void {
  let data: ClientData;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(clientDataJson)) as ClientData;
  } catch {
    throw new WebAuthnError("Client data is not JSON");
  }
  if (data.type !== type) throw new WebAuthnError("Wrong ceremony type");
  if (data.challenge !== expectedChallenge) throw new WebAuthnError("Challenge does not match");
  if (data.origin !== rp.origin) throw new WebAuthnError("Origin does not match");
  if (data.crossOrigin === true) throw new WebAuthnError("Cross-origin ceremonies are refused");
}

interface AuthenticatorData {
  flags: number;
  signCount: number;
  credentialId?: Uint8Array;
  publicKey?: Uint8Array;
}

async function parseAuthenticatorData(data: Uint8Array, rp: RelyingParty): Promise<AuthenticatorData> {
  if (data.byteLength < 37) throw new WebAuthnError("Authenticator data too short");
  const expectedRpHash = await sha256(rp.id);
  if (!crypto.subtle.timingSafeEqual(data.subarray(0, 32), expectedRpHash)) throw new WebAuthnError("Relying party does not match");
  const flags = data[32] as number;
  if (!(flags & FLAG.userPresent)) throw new WebAuthnError("User was not present");
  if (!(flags & FLAG.userVerified)) throw new WebAuthnError("User was not verified");
  const signCount = new DataView(data.buffer, data.byteOffset + 33, 4).getUint32(0);
  if (!(flags & FLAG.attestedData)) return { flags, signCount };
  if (data.byteLength < 55) throw new WebAuthnError("Attested credential data too short");
  const idLength = new DataView(data.buffer, data.byteOffset + 53, 2).getUint16(0);
  const idEnd = 55 + idLength;
  if (idLength === 0 || idLength > 1023 || idEnd > data.byteLength) throw new WebAuthnError("Bad credential id length");
  const credentialId = data.subarray(55, idEnd);
  const { offset } = decodeCborPrefix(data, idEnd);
  const publicKey = data.subarray(idEnd, offset);
  if (flags & FLAG.extensions) decodeCborPrefix(data, offset);
  else if (offset !== data.byteLength) throw new WebAuthnError("Trailing authenticator data");
  return { flags, signCount, credentialId, publicKey };
}

export interface RegistrationResponse {
  clientDataJSON: string;
  attestationObject: string;
  transports?: string[];
}

export interface VerifiedRegistration {
  credentialId: Uint8Array;
  key: CoseKey;
  signCount: number;
}

/** Runs a check and turns any parsing failure (bad base64, CBOR or key) into a WebAuthnError. */
async function asWebAuthnError<T>(check: () => Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    if (error instanceof WebAuthnError) throw error;
    throw new WebAuthnError(error instanceof Error ? error.message : "Malformed WebAuthn response");
  }
}

export const verifyRegistration = (response: RegistrationResponse, expectedChallenge: string, rp: RelyingParty): Promise<VerifiedRegistration> =>
  asWebAuthnError(() => checkRegistration(response, expectedChallenge, rp));

async function checkRegistration(response: RegistrationResponse, expectedChallenge: string, rp: RelyingParty): Promise<VerifiedRegistration> {
  parseClientData(base64UrlDecode(response.clientDataJSON), "webauthn.create", expectedChallenge, rp);
  const attestation = decodeCbor(base64UrlDecode(response.attestationObject));
  if (!(attestation instanceof Map)) throw new WebAuthnError("Attestation object is not a map");
  const authData = attestation.get("authData");
  if (!(authData instanceof Uint8Array)) throw new WebAuthnError("Attestation has no authenticator data");
  const parsed = await parseAuthenticatorData(authData, rp);
  if (!parsed.credentialId || !parsed.publicKey) throw new WebAuthnError("No credential in the registration");
  let key: CoseKey;
  try {
    key = parseCoseKey(parsed.publicKey);
  } catch (error) {
    throw new WebAuthnError(error instanceof Error ? error.message : "Bad public key");
  }
  return { credentialId: parsed.credentialId, key, signCount: parsed.signCount };
}

export interface AssertionResponse {
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
  userHandle?: string | null;
}

export interface StoredCredential {
  publicKey: Uint8Array;
  signCount: number;
}

/** Checks a sign-in and returns the authenticator's new signature counter. */
export const verifyAssertion = (response: AssertionResponse, expectedChallenge: string, rp: RelyingParty, credential: StoredCredential): Promise<number> =>
  asWebAuthnError(() => checkAssertion(response, expectedChallenge, rp, credential));

async function checkAssertion(response: AssertionResponse, expectedChallenge: string, rp: RelyingParty, credential: StoredCredential): Promise<number> {
  const clientDataJson = base64UrlDecode(response.clientDataJSON);
  parseClientData(clientDataJson, "webauthn.get", expectedChallenge, rp);
  const authData = base64UrlDecode(response.authenticatorData);
  const parsed = await parseAuthenticatorData(authData, rp);
  const message = new Uint8Array(authData.byteLength + 32);
  message.set(authData);
  message.set(await sha256(clientDataJson), authData.byteLength);
  if (!(await verifySignature(parseCoseKey(credential.publicKey), message, base64UrlDecode(response.signature)))) throw new WebAuthnError("Signature does not verify");
  // A counter that stops increasing means the key may have been copied. Authenticators that keep no
  // counter (most synced passkeys) always report zero, which is allowed.
  if ((parsed.signCount !== 0 || credential.signCount !== 0) && parsed.signCount <= credential.signCount) throw new WebAuthnError("Signature counter went backwards");
  return parsed.signCount;
}
