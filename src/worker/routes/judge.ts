import { z } from "zod";
import { body, HttpError, json } from "../http";
import { insertStatements, JUDGE_CALL_COLUMNS, JUDGMENT_COLUMNS, rowSchema } from "../tables";

const judgmentBody = rowSchema(JUDGMENT_COLUMNS).extend({ run_id: z.string() }).strict();
const callRow = rowSchema(JUDGE_CALL_COLUMNS, ["run_id", "purpose", "rubric"]);
const callsBody = z.object({
  run_id: z.string().nullish(),
  purpose: z.string(),
  rubric: z.string(),
  calls: z.array(callRow).min(1),
}).strict();
const configBody = z.object({ config: z.string().min(1) }).strict();

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, "invalid_body", z.prettifyError(result.error));
  return result.data;
}

export async function postJudgment(request: Request, db: D1Database) {
  const { run_id, ...judgment } = parse(judgmentBody, await body(request));
  const statements = [
    ...insertStatements(db, "judgments", JUDGMENT_COLUMNS, [judgment]),
    db.prepare("INSERT OR REPLACE INTO run_judgments(run_id,cache_key) VALUES (?1,?2)")
      .bind(run_id, judgment.cache_key),
  ];
  await db.batch(statements);
  return json({ run_id, cache_key: judgment.cache_key });
}

export async function getJudgment(db: D1Database, key: string) {
  const row = await db.prepare("SELECT cache_key,response FROM judgments WHERE cache_key=?1")
    .bind(key).first<{ cache_key: string; response: string }>();
  if (!row) throw new HttpError(404, "not_found", "no judgment for this cache key");
  return json({ cache_key: row.cache_key, response: JSON.parse(row.response) });
}

export async function postJudgeCalls(request: Request, db: D1Database) {
  const data = parse(callsBody, await body(request));
  const rows = data.calls.map((call) => ({
    ...call,
    run_id: data.run_id ?? null,
    purpose: data.purpose,
    rubric: data.rubric,
  }));
  const results = await db.batch(insertStatements(db, "judge_calls", JUDGE_CALL_COLUMNS, rows));
  return json({ inserted: results.reduce((sum, r) => sum + (r.meta.changes ?? 0), 0) });
}

// Freezes a study's judge configuration; a different value afterwards is a conflict
export async function putJudgeConfig(request: Request, db: D1Database, study: string) {
  const { config } = parse(configBody, await body(request));
  await db.prepare("UPDATE studies SET judge_config=?1 WHERE id=?2 AND judge_config IS NULL")
    .bind(config, study).run();
  const saved = await db.prepare("SELECT judge_config FROM studies WHERE id=?1")
    .bind(study).first<{ judge_config: string | null }>();
  if (!saved) throw new HttpError(404, "not_found", "unknown study");
  if (saved.judge_config !== config) {
    throw new HttpError(409, "judge_config_frozen", "judge configuration is frozen for this study; create a new study to change it");
  }
  return json({ study, judge_config: config });
}
