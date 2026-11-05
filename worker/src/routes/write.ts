import { z } from "zod";
import { body, HttpError, json } from "../http";
import {
  CASE_COLUMNS,
  CHECK_COLUMNS,
  insertStatements,
  LOAD_COLUMNS,
  RUN_COLUMNS,
  rowSchema,
  SAMPLE_COLUMNS,
  STUDY_COLUMNS,
  TOOL_CALL_COLUMNS,
  TURN_COLUMNS,
} from "../tables";

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HttpError(400, "invalid_body", z.prettifyError(result.error));
  }
  return result.data;
}

const caseRow = rowSchema(CASE_COLUMNS, ["study"]);
const studyBody = z.object({
  definition: rowSchema(STUDY_COLUMNS, ["id"]).shape.definition,
  cases: z.array(caseRow).default([]),
}).strict();

const sampleRow = rowSchema(SAMPLE_COLUMNS, ["run_id", "load_id"]);
const turnRow = rowSchema(TURN_COLUMNS, ["run_id"]);
const toolCallRow = rowSchema(TOOL_CALL_COLUMNS, ["run_id"]);
const checkRow = rowSchema(CHECK_COLUMNS, ["run_id"]);

const loadBody = rowSchema(LOAD_COLUMNS).extend({ samples: z.array(sampleRow).default([]) }).strict();
const runBody = z.object({
  run: rowSchema(RUN_COLUMNS),
  turns: z.array(turnRow).default([]),
  tool_calls: z.array(toolCallRow).default([]),
  checks: z.array(checkRow).default([]),
  samples: z.array(sampleRow).default([]),
}).strict();
const samplesBody = z.object({ samples: z.array(sampleRow).min(1) }).strict();

function owned(rows: Record<string, unknown>[], owner: Record<string, string>) {
  return rows.map((row) => ({ ...row, ...owner }));
}

async function apply(db: D1Database, statements: D1PreparedStatement[]) {
  if (statements.length === 0) return 0;
  const results = await db.batch(statements);
  return results.reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);
}

export async function putStudy(request: Request, db: D1Database, id: string) {
  const data = parse(studyBody, await body(request));
  const statements = [
    ...insertStatements(db, "studies", STUDY_COLUMNS, [{ id, definition: data.definition }]),
    ...insertStatements(db, "cases", CASE_COLUMNS, owned(data.cases, { study: id })),
  ];
  return json({ id, inserted: await apply(db, statements) });
}

export async function postLoad(request: Request, db: D1Database) {
  const { samples, ...load } = parse(loadBody, await body(request));
  const statements = [
    ...insertStatements(db, "model_loads", LOAD_COLUMNS, [load]),
    ...insertStatements(db, "samples", SAMPLE_COLUMNS, owned(samples, { load_id: load.id })),
  ];
  return json({ id: load.id, inserted: await apply(db, statements) });
}

export async function postRun(request: Request, db: D1Database) {
  const data = parse(runBody, await body(request));
  const owner = { run_id: data.run.id };
  const statements = [
    ...insertStatements(db, "runs", RUN_COLUMNS, [data.run]),
    ...insertStatements(db, "turns", TURN_COLUMNS, owned(data.turns, owner)),
    ...insertStatements(db, "tool_calls", TOOL_CALL_COLUMNS, owned(data.tool_calls, owner)),
    ...insertStatements(db, "checks", CHECK_COLUMNS, owned(data.checks, owner)),
    ...insertStatements(db, "samples", SAMPLE_COLUMNS, owned(data.samples, owner)),
  ];
  return json({ id: data.run.id, inserted: await apply(db, statements) });
}

export async function postRunSamples(request: Request, db: D1Database, runId: string) {
  const data = parse(samplesBody, await body(request));
  const statements = insertStatements(db, "samples", SAMPLE_COLUMNS, owned(data.samples, { run_id: runId }));
  return json({ id: runId, inserted: await apply(db, statements) });
}

export async function postLoadSamples(request: Request, db: D1Database, loadId: string) {
  const data = parse(samplesBody, await body(request));
  const statements = insertStatements(db, "samples", SAMPLE_COLUMNS, owned(data.samples, { load_id: loadId }));
  return json({ id: loadId, inserted: await apply(db, statements) });
}
