// Copies an image from the old site into Media. The address comes from an export file, so it is
// treated as hostile: only https, never localhost or a name of the local network, never a private,
// loopback or link-local IP literal (the same checks as a custom AI server, src/ai/custom-url.ts),
// no redirects followed, IMPORT_LIMITS.imageTimeoutMs to answer and IMPORT_LIMITS.imageBytes counted
// while the body streams in. The type comes from the file's own bytes (sniffMedia), never from the
// old site's Content-Type, and the file goes in through the same store as an upload.
//
// A hostname that resolves to a private address cannot be checked from a Worker, which has no DNS
// lookup; Workers' outbound fetches do not reach private networks, which covers that case.

import { IMPORT_LIMITS } from "../config";
import { isLocalHostname, isNonPublicIpLiteral } from "../ai/custom-url";
import { keyPrefix, type MediaRow, storeUpload } from "../media/store";
import { MediaError, sniffMedia } from "../media/sniff";

export type CopyFailure = "not_found" | "timeout" | "refused" | "too_large" | "not_image" | "failed";

export type CopyResult = { ok: true; media: MediaRow } | { ok: false; reason: CopyFailure };

/** The address when it is one Kaku may fetch, else null. */
export function fetchableImageUrl(address: string): URL | null {
  // Older sites wrote their own images as http; the same address is asked for over https only.
  const url = URL.parse(address.replace(/^http:\/\//i, "https://"));
  if (!url || url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (isLocalHostname(host) || isNonPublicIpLiteral(host)) return null;
  return url;
}

/** Reads at most `maxBytes` of a body; null when it is longer. */
async function readBounded(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** The file name an image is stored under: the last part of its address. */
export const imageFileName = (address: string): string => decodeURIComponentSafe(address.split(/[?#]/)[0]!.split("/").pop() ?? "") || "image";

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Stores bytes already in hand (a picture packed in a zip export) as an upload into Media. */
export async function storeImage(env: Env, bytes: Uint8Array, name: string, userId: string): Promise<CopyResult> {
  if (bytes.byteLength === 0 || bytes.byteLength > IMPORT_LIMITS.imageBytes) return { ok: false, reason: bytes.byteLength === 0 ? "not_image" : "too_large" };
  try {
    // Sniffed before storing: a PDF is a file Media takes, but not an image a post can show.
    if (sniffMedia(bytes).kind === "pdf") return { ok: false, reason: "not_image" };
    return { ok: true, media: await storeUpload(env, bytes, name, keyPrefix({ kind: "library" }), userId) };
  } catch (error) {
    if (error instanceof MediaError) return { ok: false, reason: "not_image" };
    throw error;
  }
}

/** Fetches one image and stores it in Media. Never throws for anything the old site does. */
export async function copyImage(env: Env, address: string, userId: string, fetcher: typeof fetch = (input, init) => fetch(input, init)): Promise<CopyResult> {
  const url = fetchableImageUrl(address);
  if (!url) return { ok: false, reason: "refused" };
  let response: Response;
  try {
    response = await fetcher(url.href, { redirect: "manual", signal: AbortSignal.timeout(IMPORT_LIMITS.imageTimeoutMs), headers: { Accept: "image/*" } });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, reason: timedOut ? "timeout" : "failed" };
  }
  if (response.status === 404 || response.status === 410) {
    await response.body?.cancel();
    return { ok: false, reason: "not_found" };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { ok: false, reason: response.status >= 300 && response.status < 400 ? "refused" : "failed" };
  }
  const declared = Number(response.headers.get("Content-Length") ?? "0");
  if (declared > IMPORT_LIMITS.imageBytes) {
    await response.body?.cancel();
    return { ok: false, reason: "too_large" };
  }
  let bytes: Uint8Array | null;
  try {
    bytes = await readBounded(response, IMPORT_LIMITS.imageBytes);
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, reason: timedOut ? "timeout" : "failed" };
  }
  if (!bytes) return { ok: false, reason: "too_large" };
  return storeImage(env, bytes, imageFileName(url.pathname), userId);
}
