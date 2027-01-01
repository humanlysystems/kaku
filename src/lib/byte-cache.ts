import { gauge } from "./workload";

// A cache owns only completed values. The caller supplies the cost including
// the key, and a separate item cap protects against many tiny entries.
export class ByteCache<T> {
  private readonly entries = new Map<string, { value: T; bytes: number }>();
  private used = 0;
  constructor(
    private readonly limit: number,
    private readonly items: number,
    private readonly metric?: string,
  ) {}

  get bytes(): number {
    return this.used;
  }
  get(key: string): T | undefined {
    const hit = this.entries.get(key);
    if (!hit) return;
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.value;
  }

  set(key: string, value: T, bytes: number): void {
    this.delete(key);
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > this.limit || this.items < 1) return;
    while (this.used + bytes > this.limit || this.entries.size >= this.items) {
      this.delete(this.entries.keys().next().value!);
    }
    this.entries.set(key, { value, bytes });
    this.used += bytes;
    if (this.metric) gauge(this.metric,this.used);
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.used -= entry.bytes;
    if (this.metric) gauge(this.metric,this.used);
    this.entries.delete(key);
  }

  deletePrefix(prefix: string): void {
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.used = 0;
    if (this.metric) gauge(this.metric,0);
  }
}
