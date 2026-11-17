import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { LocalD1 } from "./d1";

const DIR = join(import.meta.dir, "../../migrations");

// Applies each migrations/*.sql file once, in name order; returns the names applied now
export function migrate(db: LocalD1): string[] {
  const sqlite = db.sqlite;
  sqlite.exec("CREATE TABLE IF NOT EXISTS _migrations(name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  const done = new Set(sqlite.query("SELECT name FROM _migrations").all().map((r: any) => r.name as string));
  const applied: string[] = [];
  for (const name of readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(name)) continue;
    sqlite.transaction(() => {
      sqlite.exec(readFileSync(join(DIR, name), "utf8"));
      sqlite.query("INSERT INTO _migrations(name) VALUES (?1)").run(name);
    })();
    applied.push(name);
  }
  return applied;
}
