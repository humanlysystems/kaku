import { MEMORY } from "../config";

// The complete set is needed before deleting even one object. Spill only
// on large histories. A new lease starts a fresh mark pass before sweeping.
export class SweepMarks {
  private readonly keys = new Set<string>();
  private bytes = 0;
  private spilled = false;
  constructor(
    private readonly sql: SqlStorage,
    private readonly check: () => void,
  ) {}

  add(key: string) {
    if (this.keys.has(key)) return;
    this.keys.add(key);
    this.bytes += 2 * key.length + 96;
    if (this.bytes < MEMORY.sweepMarks) return;
    this.check();
    if (!this.spilled) {
      this.sql.exec("CREATE TABLE IF NOT EXISTS sweep_marks (key TEXT PRIMARY KEY) WITHOUT ROWID");
      this.sql.exec("DELETE FROM sweep_marks");
      this.spilled = true;
    }
    this.sql.exec("INSERT OR IGNORE INTO sweep_marks SELECT value FROM json_each(?)", JSON.stringify([...this.keys]));
    this.keys.clear();
    this.bytes = 0;
  }

  has(key: string) {
    if (this.keys.has(key)) return true;
    if (!this.spilled) return false;
    this.check();
    return this.sql.exec("SELECT 1 FROM sweep_marks WHERE key=?", key).toArray().length > 0;
  }
}
