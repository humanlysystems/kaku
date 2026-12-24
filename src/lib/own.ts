// Records keyed by names from imports, settings or themes are plain objects, so a name such as
// constructor or __proto__ would otherwise read or replace what every object inherits.

/** Reads a key only when the record holds it itself, never through Object.prototype. */
export const ownValue = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/** Sets a key as the record's own property; plain assignment to __proto__ would replace the prototype instead. */
export function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, { value, writable: true, enumerable: true, configurable: true });
}
