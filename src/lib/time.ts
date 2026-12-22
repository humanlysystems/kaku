// Times are stored as UTC ISO-8601 strings, which sort the same way as the instants they name.

/**
 * The same form, stamped by the database when the statement runs. For times that are compared with each
 * other across requests: a time taken in the Worker is older than the write that carries it.
 */
export const SQL_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export const nowIso = (now: number = Date.now()): string => new Date(now).toISOString();

export const isoAfter = (milliseconds: number, now: number = Date.now()): string => nowIso(now + milliseconds);

export const isoBefore = (milliseconds: number, now: number = Date.now()): string => nowIso(now - milliseconds);
