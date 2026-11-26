import { HttpError, json } from "../http";

interface TableSpec {
  from: string;
  filters: string[];
  order: string[];
  hide?: string[];
}

const TABLES: Record<string, TableSpec> = {
  studies: { from: "studies", filters: [], order: ["id"] },
  cases: { from: "cases", filters: ["study", "category", "split"], order: ["study", "id"] },
  model_loads: { from: "model_loads", filters: ["study", "model"], order: ["id"] },
  runs: { from: "runs", filters: ["study", "model", "state", "status", "phase", "case_id"], order: ["id"] },
  turns: { from: "turns", filters: ["run_id"], order: ["run_id", "idx"] },
  tool_calls: { from: "tool_calls", filters: ["run_id"], order: ["run_id", "idx"] },
  checks: { from: "checks", filters: ["run_id"], order: ["run_id", "idx"] },
  samples: { from: "samples", filters: ["run_id", "load_id"], order: ["rowid"] },
  judge_calls: { from: "judge_calls", filters: ["run_id", "purpose"], order: ["id"] },
};

const nonNull = (column: string) => `COALESCE(${column}, '')`;

const VIEWS: Record<string, TableSpec> = {
  v_run_summary: {
    from: "v_run_summary",
    filters: ["study", "model", "variant", "category", "phase", "state", "status"],
    order: ["id"],
  },
  v_category_success: {
    from: "v_category_success",
    filters: ["study"],
    order: ["study", "model", "variant", "context", "category"].map(nonNull),
  },
  v_failures: {
    from: "v_failures",
    filters: ["study"],
    order: ["study", "model", "variant", "context", "failure_class"].map(nonNull),
  },
  v_resources: {
    from: "v_resources",
    filters: ["study", "device", "power_modeled"],
    order: ["study", "device", "power_modeled", "model", "variant", "context"].map(nonNull),
  },
};

const LIGHT_RUN_COLUMNS = `id,study,job,attempt,state,phase,model,context,variant,mode,repeat_index,case_id,category,split,
  status,reason,failure_class,retrieval_success,model_calls,tool_invocations,valid_tool_calls,argument_errors,repairs,
  prompt_tokens,generated_tokens,cached_tokens,prefill_ms,decode_ms,http_ms,template_ms,tokenize_ms,parse_ms,validate_ms,
  tool_ms,tool_setup_ms,wall_ms,harness_other_ms,harness_peak_bytes,inference_peak_bytes,combined_peak_bytes,
  available_min_bytes,cpu_time_ms,minor_faults,major_faults,peak_temperature_c,throttled,energy_j,power_scope,power_modeled,
  milestone_score,attempted_calls,abstained,expected_calls,sample_count,memory_exceeded,verdict,provisional,excluded,pending,passed,outcome,trace`;

const MAX_LIMIT = 1000;

function encode(values: unknown[]): string {
  return btoa(JSON.stringify(values)).replaceAll("+", "-").replaceAll("/", "_");
}

function decode(cursor: string): unknown[] {
  try {
    const values = JSON.parse(atob(cursor.replaceAll("-", "+").replaceAll("_", "/")));
    if (Array.isArray(values)) return values;
  } catch {}
  throw new HttpError(400, "bad_cursor", "cursor is not valid");
}

function limitOf(url: URL, fallback: number): number {
  const raw = url.searchParams.get("limit");
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, "bad_limit", "limit must be a positive integer");
  return Math.min(n, MAX_LIMIT);
}

// Keyset-paginated SELECT over a table or view with equality filters
async function page(db: D1Database, spec: TableSpec, url: URL, columns: string, fallbackLimit: number) {
  const where: string[] = [];
  const args: unknown[] = [];
  for (const name of spec.filters) {
    const value = url.searchParams.get(name);
    if (value !== null) {
      args.push(value);
      where.push(`${name}=?${args.length}`);
    }
  }
  const limit = limitOf(url, fallbackLimit);
  const keys = spec.order.map((expr, i) => `${expr} AS _k${i}`);
  const cursor = url.searchParams.get("after");
  if (cursor !== null && spec.order.length > 0) {
    const values = decode(cursor);
    if (values.length !== spec.order.length) throw new HttpError(400, "bad_cursor", "cursor does not match this table");
    const marks = values.map((value) => (args.push(value), `?${args.length}`));
    where.push(`(${spec.order.join(",")}) > (${marks.join(",")})`);
  }
  const sql = `SELECT ${columns}${keys.length ? "," + keys.join(",") : ""} FROM ${spec.from}
    ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ${spec.order.length ? "ORDER BY " + spec.order.join(",") : ""} LIMIT ${limit + 1}`;
  const { results } = await db.prepare(sql).bind(...args).all<Record<string, unknown>>();
  const more = results.length > limit;
  const rows = results.slice(0, limit);
  const last = rows.at(-1);
  const next = more && last ? encode(spec.order.map((_, i) => last[`_k${i}`])) : null;
  for (const row of rows) for (let i = 0; i < spec.order.length; i++) delete row[`_k${i}`];
  return json({ rows, next });
}

export async function listTable(db: D1Database, name: string, url: URL) {
  const spec = TABLES[name];
  if (!spec) throw new HttpError(404, "not_found", `unknown table ${name}`);
  return page(db, spec, url, "*", 200);
}

export async function listView(db: D1Database, name: string, url: URL) {
  const spec = VIEWS[name];
  if (!spec) throw new HttpError(404, "not_found", `unknown view ${name}`);
  const light = name === "v_run_summary" && url.searchParams.get("light") === "1";
  return page(db, spec, url, light ? LIGHT_RUN_COLUMNS : "*", spec.order.length ? 500 : MAX_LIMIT);
}

export async function getStudy(db: D1Database, id: string) {
  const study = await db.prepare("SELECT * FROM studies WHERE id=?1").bind(id).first();
  if (!study) throw new HttpError(404, "not_found", "unknown study");
  const cases = await db.prepare("SELECT * FROM cases WHERE study=?1 ORDER BY id").bind(id).all();
  return json({ study, cases: cases.results });
}

const PENDING = `SELECT r.id,r.study,r.answer,r.evidence,r.final_state,c.definition AS "case",
  (SELECT json_group_array(json_object('tool',tool,'arguments',arguments,'ok',ok))
     FROM (SELECT tool,arguments,ok FROM tool_calls WHERE run_id=r.id ORDER BY idx)) AS calls
  FROM v_run_summary r JOIN cases c ON c.study=r.study AND c.id=r.case_id
  WHERE r.phase='measured' AND r.state='complete' AND r.status='awaiting_judge'`;

// Attempts waiting for a judge with their case and tool calls
export async function pendingJudge(db: D1Database, url: URL) {
  const args: unknown[] = [];
  let sql = PENDING;
  const study = url.searchParams.get("study");
  if (study !== null) {
    args.push(study);
    sql += ` AND r.study=?${args.length}`;
  }
  const after = url.searchParams.get("after");
  if (after !== null) {
    args.push(after);
    sql += ` AND r.id>?${args.length}`;
  }
  const limit = limitOf(url, 50);
  sql += ` ORDER BY r.id LIMIT ${limit + 1}`;
  const { results } = await db.prepare(sql).bind(...args).all<Record<string, unknown>>();
  const more = results.length > limit;
  const rows = results.slice(0, limit);
  const last = rows.at(-1);
  return json({ rows, next: more && last ? last.id : null });
}
