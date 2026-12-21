// Times are stored as UTC ISO-8601 strings, which sort the same way as the instants they name.

export const nowIso = (now: number = Date.now()): string => new Date(now).toISOString();

export const isoAfter = (milliseconds: number, now: number = Date.now()): string => nowIso(now + milliseconds);

export const isoBefore = (milliseconds: number, now: number = Date.now()): string => nowIso(now - milliseconds);
