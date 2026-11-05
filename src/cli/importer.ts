import { Database } from "bun:sqlite";
import type { Client } from "./client";
import type { Row } from "./util";

const SAMPLE_COLUMNS = [
  "idx", "t_ms", "harness_bytes", "inference_bytes", "available_bytes", "cpu_ms",
  "temperature_c", "throttled", "power_w", "minor_faults", "major_faults",
];

function pick(row: Row, omit: string[]): Row {
  return Object.fromEntries(Object.entries(row).filter(([k, v]) => !omit.includes(k) && v !== null));
}

// Ids in the local file are integers; D1 ids are text derived from study, job and attempt
export const runId = (row: Row) => `${String(row.study).slice(0, 12)}-${String(row.job).slice(0, 16)}-${row.attempt}`;
export const loadId = (row: Row) => `${String(row.study).slice(0, 12)}-load-${row.id}`;

export interface ImportResult {
  studies: number;
  loads: number;
  runs: number;
}

// Posts every study, model load and finished attempt of a schema v2 native.sqlite3
export async function importLocal(client: Client, path: string): Promise<ImportResult> {
  const db = new Database(path, { readonly: true });
  const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;
  if (version !== 2) throw new Error(`unsupported native.sqlite3 schema version ${version}; expected 2`);
  const result: ImportResult = { studies: 0, loads: 0, runs: 0 };

  for (const study of db.query<Row, []>("SELECT id,definition FROM studies").all()) {
    const cases = db.query<Row, [string]>(
      "SELECT id,hash,category,split,tags,definition FROM cases WHERE study=?",
    ).all(study.id);
    await client.put(`/v1/studies/${study.id}`, { definition: study.definition, cases });
    result.studies++;
  }

  const loads = db.query<Row, []>("SELECT * FROM model_loads ORDER BY id").all();
  for (const load of loads) {
    const samples = db.query<Row, [number]>(
      `SELECT ${SAMPLE_COLUMNS.join(",")} FROM samples WHERE load_id=? ORDER BY idx`,
    ).all(load.id).map((s) => pick(s, []));
    await client.post("/v1/loads", { ...pick(load, []), id: loadId(load), samples });
    result.loads++;
  }
  const loadIds = new Map(loads.map((l) => [l.id, loadId(l)]));

  for (const run of db.query<Row, []>("SELECT * FROM runs WHERE state IN ('complete','interrupted') ORDER BY id").all()) {
    const body = {
      run: { ...pick(run, ["id"]), id: runId(run), load_id: run.load_id === null ? undefined : loadIds.get(run.load_id) },
      turns: db.query<Row, [number]>("SELECT * FROM turns WHERE run_id=? ORDER BY idx").all(run.id).map((r) => pick(r, ["run_id"])),
      tool_calls: db.query<Row, [number]>("SELECT * FROM tool_calls WHERE run_id=? ORDER BY idx").all(run.id).map((r) => pick(r, ["run_id"])),
      checks: db.query<Row, [number]>("SELECT * FROM checks WHERE run_id=? ORDER BY idx").all(run.id).map((r) => pick(r, ["run_id"])),
      samples: db.query<Row, [number]>(
        `SELECT ${SAMPLE_COLUMNS.join(",")} FROM samples WHERE run_id=? ORDER BY idx`,
      ).all(run.id).map((r) => pick(r, [])),
    };
    await client.post("/v1/runs", body);
    result.runs++;
  }
  db.close();
  return result;
}
