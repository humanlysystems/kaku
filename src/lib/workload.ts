// Only the offline benchmark defines this flag. Counters contain no request data.
declare const KAKU_MEASURE: boolean;
const enabled = typeof KAKU_MEASURE !== "undefined" && KAKU_MEASURE;
const stats = enabled ? ((globalThis as typeof globalThis & { __kakuStats?: Record<string,number> }).__kakuStats = Object.create(null) as Record<string,number>) : null;

export function gauge(key: string, value: number) {
  if (stats) stats[key] = value;
}
export function beginWork(key: string) {
  if (!stats) return;
  const active = stats[key] = (stats[key] ?? 0) + 1;
  stats[key + "Calls"] = (stats[key + "Calls"] ?? 0) + 1;
  stats[key + "Max"] = Math.max(active,stats[key + "Max"] ?? 0);
  return () => { stats[key] = (stats[key] ?? 1) - 1; };
}
