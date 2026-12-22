// Response builders and the typed error that API handlers throw. Users see the message; the detail
// stays in the logs.

import type { SafeHtml } from "../lib/html";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const badRequest = (message: string, extra?: Record<string, unknown>) => new HttpError(400, "bad_request", message, extra);
export const unauthorized = (message = "Sign in to continue.") => new HttpError(401, "unauthorized", message);
export const forbidden = (message = "You do not have permission to do that.") => new HttpError(403, "forbidden", message);
export const notFound = (message = "Not found.") => new HttpError(404, "not_found", message);
export const conflict = (message: string, extra?: Record<string, unknown>) => new HttpError(409, "conflict", message, extra);
export const tooMany = (message = "Too many tries. Wait a while and try again.") => new HttpError(429, "rate_limited", message);
/** Its own error code, so the sign-in screen can still take a code that was already sent. */
export const codesPaused = (message: string) => new HttpError(429, "codes_paused", message);
export const needsRecentSignIn = () => new HttpError(403, "recent_sign_in", "Sign in again to do this.");

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...headers } });
}

export function htmlResponse(body: SafeHtml | string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(String(body), { status, headers: { "Content-Type": "text/html; charset=utf-8", ...headers } });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) return json({ error: error.code, message: error.message, ...error.extra }, error.status);
  console.error(JSON.stringify({ event: "unhandled_error", message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined }));
  return json({ error: "server_error", message: "Something went wrong. Try again." }, 500);
}

/** Whether the body is declared as JSON. One rule for everyone who asks, so no spelling of the type is JSON to one and not to another. */
export const isJsonBody = (request: Request): boolean => (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";

/** Reads a JSON request body with a size cap, so a large body cannot exhaust memory. */
export async function readJson<T = unknown>(request: Request, maxBytes = 1_000_000): Promise<T> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > maxBytes) throw new HttpError(413, "too_large", "The request is too large.");
  if (!isJsonBody(request)) throw badRequest("Send JSON.");
  const text = await readTextCapped(request, maxBytes);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw badRequest("The request is not valid JSON.");
  }
}

export async function readTextCapped(request: Request, maxBytes: number): Promise<string> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new HttpError(413, "too_large", "The request is too large.");
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}
