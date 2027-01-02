// Exceptions can contain addresses, request URLs, provider responses and even sign-in codes.
// Derive a fixed category without reading the thrown value's name, message, stack or cause.
export type ExportStage = "settings" | "menus" | "entries" | "media" | "directory";

interface FailureContext {
  attempt?: number;
  failures?: number;
  status?: number | null;
  count?: number;
  generationShown?: number | null;
  stage?: ExportStage;
  files?: number;
  bytes?: number;
}

export function logFailure(event: string, error?: unknown, context: FailureContext = {}): void {
  const category = error instanceof TypeError ? "type" : error instanceof RangeError ? "range" : error instanceof SyntaxError ? "syntax" : error instanceof Error ? "error" : "unknown";
  const { attempt, failures, status, count, generationShown, stage, files, bytes } = context;
  console.error(JSON.stringify({ event, category, attempt, failures, status, count, generationShown, stage, files, bytes }));
}

/** Keep the task rejected for retry, without handing a private exception to the runtime. */
export function taskFailure(event: "queue_failed" | "cron_failed" | "background_task_failed", error: unknown): never {
  logFailure(event, error);
  throw new Error(event);
}
