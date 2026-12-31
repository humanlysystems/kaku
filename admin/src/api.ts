// Calls the admin API on the same origin. The session cookie is SameSite=Strict and HttpOnly, so
// the app never sees it; every call sends JSON and reads the server's error shape back.

import { SESSION } from "../../src/config";

export interface ApiErrorBody {
  error: string;
  message: string;
  field?: string;
  [extra: string]: unknown;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
  }
  get field(): string | undefined {
    return this.body.field;
  }
}

/** Of this page: open or never begun, over with the page kept for copying, or over and the page left. */
export type SessionState = "open" | "kept" | "left";

/** Set by main.ts: where the API lives and what happens when the session is gone. session.ts sets sessionState. */
export const apiConfig = { onPublishing: (_job: string, _published?: boolean): void => {}, base: "/ctrl/api", onSignedOut: (): void | Promise<void> => {}, onOtherPerson: (_path?: string): void => {}, onNeedsPasskey: () => {}, onMaintenance: () => {}, sessionState: (): SessionState => "open" };

/** Changes that need nobody signed in, besides everything under /auth/. */
const PUBLIC_CHANGES = new Set(["/account/email/confirm"]);

/**
 * Whose page this is, set by loadMe. Every request names them, and the server refuses it when the shared
 * cookie belongs to someone else by now. It outlives the session: work the first
 * person left running, such as a row of uploads, must never go on as whoever signs in here next.
 */
export const pageOwner = { id: null as string | null };
const ownerHeader = (): Record<string, string> => (pageOwner.id ? { [SESSION.personHeader]: pageOwner.id } : {});

/** When the last request that the server counts as activity was sent, so the idle watch asks only when nothing else has. */
export const lastActivity = { reportedAt: 0 };

interface RequestOptions {
  /** A request nobody made, such as polling: it must not keep the person signed in. */
  background?: boolean;
  /** Asks who is signed in, whoever that is: a 401 is returned to the caller and nothing else happens. Limited to ANSWER_WITHIN_MS. */
  quiet?: boolean;
  /** Fails when no whole answer came in this time, for a caller that asks nothing else meanwhile. */
  timeoutMs?: number;
  /** Keeps a request that changes the session cookie from being sent once this aborts. One already sent goes on, as its answer carries the new cookie. */
  unless?: AbortSignal;
  /** A read that starting up and signing in wait for before they draw: it is answered even once the page was left. */
  settles?: boolean;
}

/** Requests whose answer replaces the session cookie: the old one stops working before the browser has the new one. */
const COOKIE_CHANGES = new Set(["/auth/code/verify", "/auth/passkey/verify", "/auth/invite", "/auth/logout", "/me/reauth/code/verify", "/me/passkeys", "/me/sessions/end-others", "/account/email/confirm"]);
const COOKIE_LOCK = "kaku-session-cookie";
/**
 * How long such a request may take. It holds the lock, so one that hangs would keep every other tab waiting. Long
 * enough for a slow connection: the new cookie is lost with an answer that is given up, and the person signs in again.
 */
const COOKIE_CHANGE_WITHIN_MS = 20_000;
/** The same for a request that later ones wait for or share: unanswered, it would stop them all. */
export const SHARED_ANSWER_WITHIN_MS = 20_000;
/** How long a request waits for one in another tab before it fails: longer than that one may take. */
const COOKIE_WAIT_MS = 25_000;

/**
 * How long a question about the session may take. One that hangs would hold up the next, and one that holds
 * the lock would hold up every other tab, so this is shorter than their wait for it.
 */
export const ANSWER_WITHIN_MS = 8_000;

/** Aborts with the first of the two. AbortSignal.any does the same, but Safari has it only from 17.4. */
function eitherAborts(first: AbortSignal, second: AbortSignal): AbortSignal {
  const either = new AbortController();
  for (const signal of [first, second]) {
    if (signal.aborted) either.abort(signal.reason);
    else signal.addEventListener("abort", () => either.abort(signal.reason), { once: true, signal: either.signal });
  }
  return either.signal;
}

/**
 * Sends while no other tab is in the middle of changing the session cookie. Asking who is signed in
 * during a change would find the old cookie ended and sign out a person who has just confirmed. After
 * the wait it fails and is never sent: a confirmation that answers late would sign a browser back in that
 * had just been told it logged out.
 */
async function withCookieLock<T>(mode: LockMode, send: () => Promise<T>, unless?: AbortSignal): Promise<T> {
  unless?.throwIfAborted();
  if (!navigator.locks) return send();
  const waited = AbortSignal.timeout(COOKIE_WAIT_MS);
  return await navigator.locks.request(COOKIE_LOCK, { mode, signal: unless ? eitherAborts(waited, unless) : waited }, () => {
    unless?.throwIfAborted();
    return send();
  });
}

/** Whether a request changes something in the signed-in person's name. Logging out does not count. */
const isPersonsChange = (method: string, path: string): boolean => method !== "GET" && !path.startsWith("/auth/") && !PUBLIC_CHANGES.has(path);

/**
 * A page whose session ended changes nothing, although the server would accept it once the same person has
 * signed in from another tab: they may have stored newer work there.
 */
function refuseAfterSession(): void {
  const state = apiConfig.sessionState();
  if (state === "open") return;
  if (state === "kept") apiConfig.onSignedOut();
  throw new ApiError(401, { error: "unauthorized", message: "Sign in to continue." });
}

/**
 * Whatever a page left running gets no answer once the page was left, be it an upload, a delayed save or a
 * screen still loading: its next step or its error would show on the sign-in screen. The next sign-in starts a
 * fresh page (loadMe). What the sign-in screens ask for themselves is answered: see `quiet` and `settles`.
 */
async function request<T>(...call: Parameters<typeof exchange>): Promise<T> {
  const [method, path, , , options] = call;
  const isScreensRead = method === "GET" && !options?.quiet && !options?.settles && !path.startsWith("/auth/");
  const isUnwanted = () => (isScreensRead || isPersonsChange(method, path)) && apiConfig.sessionState() === "left";
  const never = new Promise<never>(() => undefined);
  try {
    const answer = await exchange<T>(...call);
    return isUnwanted() ? never : answer;
  } catch (error) {
    if (isUnwanted()) return never;
    throw error;
  }
}

async function exchange<T>(method: string, path: string, body?: unknown, raw?: Blob | ArrayBuffer | FormData, options: RequestOptions = {}): Promise<T> {
  const isChange = isPersonsChange(method, path);
  if (isChange) refuseAfterSession();
  const headers: Record<string, string> = { Accept: "application/json", ...(options.quiet ? {} : ownerHeader()) };
  if (method === "POST" && /^\/entries\/[^/]+\/(?:publish|unpublish)$/.test(path)) headers.Prefer = "respond-async";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // A form sets its own multipart Content-Type, with the boundary the browser picks.
  if (raw !== undefined && !(raw instanceof FormData)) headers["Content-Type"] = "application/octet-stream";
  if (options.background) headers[SESSION.backgroundHeader] = "1";
  const changesCookie = method === "POST" && COOKIE_CHANGES.has(path);
  const timeoutMs = options.timeoutMs ?? (options.quiet ? ANSWER_WITHIN_MS : changesCookie ? COOKIE_CHANGE_WITHIN_MS : 0);
  let signal: AbortSignal | undefined;
  let sentAt = 0;
  const send = () => {
    // Asked again, as the session may have ended during the wait for the lock. Thrown, so the lock is let go.
    if (isChange) refuseAfterSession();
    // Counted from the sending, not from the wait for the lock.
    if (timeoutMs) signal = AbortSignal.timeout(timeoutMs);
    sentAt = Date.now();
    return fetch(`${apiConfig.base}${path}`, {
      method,
      headers,
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
  };
  const response = await (changesCookie ? withCookieLock("exclusive", send, options.unless) : options.quiet ? withCookieLock("shared", send) : send());
  const data = (await response.json().catch(() => {
    // Out of time halfway through the answer.
    signal?.throwIfAborted();
    return { error: "bad_response", message: "The server sent an answer the admin could not read." };
  })) as T & ApiErrorBody;
  if (response.ok) {
    // The server counts a request as it arrives. What someone does while a slow answer is on its way is not in it.
    if (!options.background) lastActivity.reportedAt = Math.max(lastActivity.reportedAt, sentAt);
    // Appearance follows its own receipt in the Save bar.
    if (method !== "GET" && path !== "/appearance") {
      const receipt = data as { job?: string; live?: boolean };
      if (receipt?.job && !receipt.live) apiConfig.onPublishing(receipt.job, path.endsWith("/publish"));
    }
    return data;
  }
  if (response.status === 401 && !options.quiet && !path.startsWith("/auth/")) apiConfig.onSignedOut();
  if (response.status === 403 && data.message?.startsWith("Add a passkey")) apiConfig.onNeedsPasskey();
  // A refusal because maintenance began after the screen loaded: the frame shows the notice, and the
  // server's own message reaches the person through the usual error toast.
  if (response.status === 503 && data.error === "maintenance") apiConfig.onMaintenance();
  throw new ApiError(response.status, data);
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>("GET", path, undefined, undefined, options),
  post: <T>(path: string, body: unknown = {}, options?: RequestOptions) => request<T>("POST", path, body, undefined, options),
  put: <T>(path: string, body: unknown, options?: RequestOptions) => request<T>("PUT", path, body, undefined, options),
  delete: <T>(path: string) => request<T>("DELETE", path),
  upload: <T>(path: string, file: Blob | ArrayBuffer) => request<T>("POST", path, undefined, file),
  /** Sends several files and fields at once, as a multipart form. */
  form: <T>(path: string, form: FormData) => request<T>("POST", path, undefined, form),
};

/** Builds a query string from defined values only. */
export const query = (values: Record<string, string | number | boolean | undefined | null>): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
};
