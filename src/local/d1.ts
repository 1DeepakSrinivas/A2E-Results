import { Database, type SQLQueryBindings } from "bun:sqlite";

interface Meta {
  changes: number;
  last_row_id: number;
}

interface Result<T> {
  results: T[];
  success: true;
  meta: Meta;
}

class Statement {
  constructor(
    private readonly db: Database,
    private readonly sql: string,
    private readonly values: SQLQueryBindings[] = [],
  ) {}

  bind(...values: SQLQueryBindings[]) {
    return new Statement(this.db, this.sql, values);
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.query(this.sql).get(...this.values) as T | null) ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<Result<T>> {
    return this.runSync<T>();
  }

  async run(): Promise<Result<never>> {
    return this.runSync<never>();
  }

  // Executes the statement and reports rows and the change count
  runSync<T>(): Result<T> {
    const query = this.db.query(this.sql);
    const results = query.all(...this.values) as T[];
    const { changes, id } = this.db.query("SELECT changes() AS changes, last_insert_rowid() AS id")
      .get() as { changes: number; id: number };
    return { results, success: true, meta: { changes, last_row_id: id } };
  }
}

// D1Database subset used by the Worker routes, backed by bun:sqlite
export class LocalD1 {
  constructor(readonly sqlite: Database) {
    sqlite.exec("PRAGMA foreign_keys=ON");
  }

  prepare(sql: string) {
    return new Statement(this.sqlite, sql);
  }

  // Runs the statements in one transaction; any failure rolls all of them back
  async batch(statements: Statement[]): Promise<Result<unknown>[]> {
    return this.sqlite.transaction(() => statements.map((s) => s.runSync<unknown>()))();
  }

  async exec(sql: string) {
    this.sqlite.exec(sql);
    return { count: 1, duration: 0 };
  }
}

export function openDatabase(path: string): LocalD1 {
  const sqlite = new Database(path, { create: true });
  sqlite.exec("PRAGMA journal_mode=WAL");
  return new LocalD1(sqlite);
}
