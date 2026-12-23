// Calls the admin API on the same origin. The session cookie is SameSite=Strict and HttpOnly, so
// the app never sees it; every call sends JSON and reads the server's error shape back.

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

/** Set by main.ts: where the API lives and what happens when the session is gone. */
export const apiConfig = { base: "/ctrl/api", onSignedOut: () => {}, onNeedsPasskey: () => {}, onMaintenance: () => {} };

async function request<T>(method: string, path: string, body?: unknown, raw?: Blob | ArrayBuffer | FormData): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // A form sets its own multipart Content-Type, with the boundary the browser picks.
  if (raw !== undefined && !(raw instanceof FormData)) headers["Content-Type"] = "application/octet-stream";
  const response = await fetch(`${apiConfig.base}${path}`, {
    method,
    headers,
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    credentials: "same-origin",
    cache: "no-store",
  });
  const data = (await response.json().catch(() => ({ error: "bad_response", message: "The server sent an answer the admin could not read." }))) as T & ApiErrorBody;
  if (response.ok) return data;
  if (response.status === 401 && !path.startsWith("/auth/")) apiConfig.onSignedOut();
  if (response.status === 403 && data.message?.startsWith("Add a passkey")) apiConfig.onNeedsPasskey();
  // A refusal because maintenance began after the screen loaded: the frame shows the notice, and the
  // server's own message reaches the person through the usual error toast.
  if (response.status === 503 && data.error === "maintenance") apiConfig.onMaintenance();
  throw new ApiError(response.status, data);
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body: unknown = {}) => request<T>("POST", path, body),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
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
