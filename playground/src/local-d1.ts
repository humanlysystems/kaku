// D1's interface over a Durable Object's own SQLite, with the parts Kaku uses: prepare, bind, first,
// all, run and batch. A batch is one transaction, as on D1.

type SqlValue = string | number | null | ArrayBuffer;

function toSqlValue(value: unknown): SqlValue {
  if (value === null || typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice().buffer;
  throw new TypeError(`D1_TYPE_ERROR: Type '${typeof value}' not supported for value '${String(value)}'`);
}

class LocalStatement {
  constructor(
    private readonly sql: SqlStorage,
    private readonly query: string,
    private readonly values: SqlValue[] = [],
  ) {}

  bind(...values: unknown[]): LocalStatement {
    return new LocalStatement(this.sql, this.query, values.map(toSqlValue));
  }

  execute() {
    const cursor = this.sql.exec(this.query, ...this.values);
    const results = cursor.toArray();
    // changes() keeps the count of the last statement that wrote, so it is asked only after one that did.
    const changes = cursor.rowsWritten === 0 ? 0 : Number(this.sql.exec("SELECT changes() AS n").one().n);
    return { success: true as const, results, meta: { changes, size_after: this.sql.databaseSize, rows_read: cursor.rowsRead, rows_written: cursor.rowsWritten } };
  }

  // Async, so a failed statement rejects as it does on D1 instead of throwing at the call.
  async run() {
    return this.execute();
  }

  async all() {
    return this.execute();
  }

  async first(column?: string) {
    const row = this.execute().results[0];
    if (!row) return null;
    return column === undefined ? row : (row[column] ?? null);
  }
}

export function localD1(storage: DurableObjectStorage): D1Database {
  const database = {
    prepare: (query: string) => new LocalStatement(storage.sql, query),
    batch: async (statements: LocalStatement[]) => storage.transactionSync(() => statements.map((statement) => statement.execute())),
  };
  // Kaku uses only these two methods and their results; the rest of D1's interface is not there.
  return database as unknown as D1Database;
}
