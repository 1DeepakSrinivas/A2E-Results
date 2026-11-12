import { z } from "zod";

// Column kinds: t text, i integer (booleans become 0/1), r real, j JSON stored as text
type Kind = "t" | "i" | "r" | "j";
export interface Col {
  name: string;
  kind: Kind;
  required: boolean;
}

function cols(spec: string): Col[] {
  return spec.split(/\s+/).filter(Boolean).map((item) => {
    const required = item.endsWith("!");
    const [name, kind] = item.replace("!", "").split(":");
    return { name, kind: kind as Kind, required };
  });
}

export const STUDY_COLUMNS = cols("id:t! definition:j!");
export const CASE_COLUMNS = cols(
  "study:t! id:t! hash:t! category:t! split:t! tags:j! definition:j!",
);
export const LOAD_COLUMNS = cols(
  "id:t! study:t! model:t! context:i! load_ms:r peak_bytes:i template_sha256:t template:t server_version:t props:j error:t",
);
export const RUN_COLUMNS = cols(`
  id:t! study:t! job:t! attempt:i! state:t! phase:t! model:t! context:i! variant:t!
  variant_config:j! mode:t! repeat_index:i! case_id:t! category:t! split:t! load_id:t trace:t!
  status:t reason:t failure_class:t answer:t evidence:j final_state:j retrieval_success:i
  model_calls:i tool_invocations:i valid_tool_calls:i argument_errors:i repairs:i
  prompt_tokens:i generated_tokens:i cached_tokens:i prefill_ms:r decode_ms:r http_ms:r
  template_ms:r tokenize_ms:r parse_ms:r validate_ms:r tool_ms:r tool_setup_ms:r wall_ms:r
  harness_other_ms:r harness_peak_bytes:i inference_peak_bytes:i combined_peak_bytes:i
  available_min_bytes:i cpu_time_ms:i minor_faults:i major_faults:i peak_temperature_c:r
  throttled:t energy_j:r power_scope:t sample_count:i memory_exceeded:i
  milestone_score:r attempted_calls:i abstained:i expected_calls:i`);
export const TURN_COLUMNS = cols(`
  run_id:t! idx:i! visible_tools:i template_ms:r tokenize_ms:r http_ms:r prefill_ms:r decode_ms:r
  prompt_tokens:i cached_tokens:i generated_tokens:i parse_ms:r parse_status:t! leading_text:t parse_error:t raw_text:t`);
export const TOOL_CALL_COLUMNS = cols(`
  run_id:t! idx:i! turn:i! tool:t! arguments:j! valid:i! ok:i! validate_ms:r ms:r output_bytes:i output:t output_truncated:i error:t`);
export const CHECK_COLUMNS = cols(
  "run_id:t! idx:i! kind:t! label:t! passed:i! failure_class:t",
);
export const SAMPLE_COLUMNS = cols(`
  run_id:t load_id:t idx:i! t_ms:r! harness_bytes:i inference_bytes:i available_bytes:i cpu_ms:i
  temperature_c:r throttled:t power_w:r minor_faults:i major_faults:i`);
export const JUDGMENT_COLUMNS = cols("cache_key:t! rubric:t! config:j! response:j!");
export const JUDGE_CALL_COLUMNS = cols(`
  run_id:t purpose:t! rubric:t! attempt:i! model:t provider:t response_id:t prompt_tokens:i
  completion_tokens:i cost:r wall_ms:r ok:i! error:t`);

function field(col: Col): z.ZodType<any> {
  let base: z.ZodType<any>;
  if (col.kind === "t") base = z.string();
  else if (col.kind === "r") base = z.number();
  else if (col.kind === "i") base = z.union([z.number().int(), z.boolean()]);
  else base = z.union([z.string(), z.number(), z.boolean(), z.array(z.any()), z.record(z.string(), z.any())]);
  return col.required ? base : base.nullish();
}

// Strict row schema: unknown keys are rejected so contract typos surface early
export function rowSchema(columns: Col[], omit: string[] = []) {
  const shape: Record<string, z.ZodType<any>> = {};
  for (const col of columns) {
    if (!omit.includes(col.name)) shape[col.name] = field(col);
  }
  return z.object(shape).strict();
}

// Row with only the table's columns, in storable form
export function normalize(row: Record<string, unknown>, columns: Col[]) {
  const out: Record<string, string | number | null> = {};
  for (const col of columns) {
    const value = row[col.name];
    if (value === undefined || value === null) out[col.name] = null;
    else if (typeof value === "boolean") out[col.name] = value ? 1 : 0;
    else if (col.kind === "j" && typeof value !== "string") out[col.name] = JSON.stringify(value);
    else out[col.name] = value as string | number;
  }
  return out;
}

const CHUNK_BYTES = 400_000;

// One INSERT OR IGNORE per size-limited chunk; rows travel as a single JSON parameter
export function insertStatements(
  db: D1Database,
  table: string,
  columns: Col[],
  rows: Record<string, unknown>[],
): D1PreparedStatement[] {
  const names = columns.map((c) => c.name);
  const select = names.map((n) => `json_extract(value,'$.${n}')`).join(",");
  const sql = `INSERT OR IGNORE INTO ${table}(${names.join(",")}) SELECT ${select} FROM json_each(?1)`;
  const statements: D1PreparedStatement[] = [];
  let chunk: string[] = [];
  let size = 0;
  for (const row of rows) {
    const text = JSON.stringify(normalize(row, columns));
    if (chunk.length > 0 && size + text.length > CHUNK_BYTES) {
      statements.push(db.prepare(sql).bind(`[${chunk.join(",")}]`));
      chunk = [];
      size = 0;
    }
    chunk.push(text);
    size += text.length + 1;
  }
  if (chunk.length > 0) statements.push(db.prepare(sql).bind(`[${chunk.join(",")}]`));
  return statements;
}
