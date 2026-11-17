import "../cli/env";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import worker from "../worker/index";
import type { Env } from "../worker/auth";
import { openDatabase } from "./d1";
import { migrate } from "./migrate";

const port = Number(process.env.PORT ?? 8787);
const path = process.env.LOCAL_DB ?? "data/a2e-results.sqlite3";
const { WRITE_TOKEN, READ_TOKEN } = process.env;
if (!WRITE_TOKEN || !READ_TOKEN) {
  console.error("WRITE_TOKEN and READ_TOKEN must be set in .env or the shell");
  process.exit(1);
}

mkdirSync(dirname(path), { recursive: true });
const db = openDatabase(path);
const applied = migrate(db);
if (applied.length > 0) console.log(`applied ${applied.join(", ")}`);

const env = { DB: db, WRITE_TOKEN, READ_TOKEN } as unknown as Env;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  maxRequestBodySize: 256 * 1024 * 1024,
  fetch: (request) => worker.fetch(request, env),
});
console.log(`a2e-results listening on http://${server.hostname}:${server.port} (${path})`);
