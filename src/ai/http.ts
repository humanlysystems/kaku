// Outbound calls to AI providers and Akismet. Every call has a time limit, follows no redirects and
// reads at most a fixed number of bytes, so a slow, hostile or misconfigured server can neither hold
// a request open nor fill the Worker's memory.

export const PROVIDER_TIMEOUT_MS = 15_000;
export const MAX_PROVIDER_RESPONSE_BYTES = 256 * 1024;

/** A provider call that failed. The message is safe to show the owner and to log: it never holds a key or a reply body. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

/**
 * Sends one request and returns the body as text. A redirect counts as a failure: following one
 * could carry the API key to a host the owner never named.
 */
export async function fetchBounded(url: string, init: RequestInit): Promise<{ status: number; text: string; headers: Headers }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new ProviderError(timedOut ? "The server did not answer in time." : "The server could not be reached.");
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new ProviderError("The server answered with a redirect, which Kaku does not follow.", response.status);
  }
  const text = await readCapped(response, MAX_PROVIDER_RESPONSE_BYTES);
  if (!response.ok) throw new ProviderError(describeStatus(response.status), response.status);
  return { status: response.status, text, headers: response.headers };
}

export async function fetchJson(url: string, init: RequestInit): Promise<unknown> {
  const { text } = await fetchBounded(url, init);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderError("The server's answer was not JSON.");
  }
}

function describeStatus(status: number): string {
  if (status === 401 || status === 403) return "The key was refused.";
  if (status === 404) return "The address or model was not found.";
  if (status === 429) return "The provider is limiting requests. Try again later.";
  return `The server answered with an error (${status}).`;
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ProviderError("The server's answer was too large.");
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
