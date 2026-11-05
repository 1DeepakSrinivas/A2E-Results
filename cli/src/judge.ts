import { readFile } from "node:fs/promises";
import type { Client } from "./client";
import { ApiError } from "./client";
import type { JudgeConfig } from "./config";
import * as handoff from "./handoff";
import type { Transport } from "./llm";
import type { Rubric } from "./rubric";
import { canonicalHash, type Row } from "./util";

export interface CallRecord {
  attempt: number;
  ok: boolean;
  error: string | null;
  response_id: string | null;
  model: string | null;
  provider: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  cost: number | null;
  wall_ms: number;
}

interface Pending {
  id: string;
  study: string;
  rubric: string;
  packet: Row;
}

export interface JudgeSummary {
  judged: number;
  cached: number;
  unscored: number;
  requests: number;
  calibration: Row | null;
  provisional: boolean;
}

class Budget {
  used = 0;
  constructor(readonly max: number) {}
  get exhausted() {
    return this.used >= this.max;
  }
}

// Up to two requests; an unscorable result carries the errors instead of failing the pass
export async function call(
  transport: Transport,
  rubric: Rubric,
  packet: Row,
  budget: Budget,
): Promise<{ result: Row; records: CallRecord[] }> {
  const failures: string[] = [];
  const records: CallRecord[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    if (budget.exhausted) break;
    budget.used++;
    const record: CallRecord = {
      attempt, ok: false, error: null, response_id: null, model: null, provider: null,
      prompt_tokens: null, completion_tokens: null, cost: null, wall_ms: 0,
    };
    const start = performance.now();
    try {
      const completion = await transport.complete(rubric, packet);
      record.response_id = completion.responseId;
      record.model = completion.model;
      record.provider = completion.provider;
      record.prompt_tokens = completion.promptTokens;
      record.completion_tokens = completion.completionTokens;
      record.cost = completion.cost;
      if (!completion.finished) throw new Error("judge response did not finish normally");
      const result: Row = { ...rubric.assess(JSON.parse(completion.content), packet) };
      result.retry_errors = failures;
      record.ok = true;
      record.wall_ms = performance.now() - start;
      records.push(record);
      return { result, records };
    } catch (error) {
      record.wall_ms = performance.now() - start;
      record.error = error instanceof Error ? error.message : String(error);
      failures.push(record.error);
      records.push(record);
    }
  }
  return { result: { verdict: "unscored", errors: failures }, records };
}

async function logCalls(client: Client, runId: string | null, purpose: string, rubric: string, records: CallRecord[]) {
  if (!records.length) return;
  await client.post("/v1/judge_calls", { run_id: runId, purpose, rubric, calls: records });
}

async function cached(client: Client, key: string): Promise<Row | null> {
  try {
    return (await client.get(`/v1/judgments/${key}`)).response;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

async function pending(client: Client, rubrics: Map<string, Rubric>, study?: string): Promise<Pending[]> {
  const out: Pending[] = [];
  let after: string | undefined;
  do {
    const page = await client.get("/v1/judge/pending", { study, after, limit: 50 });
    for (const raw of page.rows) {
      const row = handoff.inflate(raw);
      const name = row.case?.judge?.rubric;
      if (!rubrics.has(name)) throw new Error(`case ${row.case?.id} names unknown rubric ${name}`);
      out.push({ id: row.id, study: row.study, rubric: name, packet: handoff.packet(row.case, row) });
    }
    after = page.next ?? undefined;
  } while (after);
  return out;
}

export function studyConfig(config: JudgeConfig, rubrics: Map<string, Rubric>, used: Set<string>): Row {
  const hashes = Object.fromEntries([...used].sort().map((n) => [n, rubrics.get(n)!.hash]));
  return {
    model: config.model,
    provider: config.provider,
    temperature: config.temperature ?? null,
    max_tokens: config.max_tokens,
    structured: config.structured,
    rubrics: hashes,
  };
}

async function calibrate(
  client: Client,
  transport: Transport,
  rubrics: Map<string, Rubric>,
  path: string,
  budget: Budget,
): Promise<Row> {
  const set = JSON.parse(await readFile(path, "utf8"));
  if (typeof set.reviewed_by !== "string" || !set.reviewed_by.trim()) {
    throw new Error("calibration requires a named human reviewer; supplied examples are unreviewed");
  }
  const rubric = rubrics.get(set.rubric ?? "retrieval_summary");
  if (!rubric) throw new Error(`calibration names unknown rubric ${set.rubric}`);
  if (!Array.isArray(set.cases) || set.cases.length < 4) {
    throw new Error("calibration needs at least four human-scored cases");
  }
  const errors: number[] = [];
  let matches = 0;
  for (const item of set.cases) {
    if (budget.exhausted) throw new Error("request budget exhausted during calibration");
    const { result, records } = await call(transport, rubric, item.packet, budget);
    await logCalls(client, null, "calibration", rubric.label, records);
    if (result.verdict === item.expected_verdict) matches++;
    for (const d of rubric.data.dimensions) {
      const actual = result.assessment?.dimensions?.[d.name]?.score;
      if (typeof actual !== "number") throw new Error("unscored calibration response");
      const expected = item.scores?.[d.name];
      if (typeof expected !== "number") throw new Error("human dimension score missing");
      if (expected < 0 || expected > 4) throw new Error("invalid human score");
      errors.push(Math.abs(actual - expected));
    }
  }
  const mae = errors.reduce((a, b) => a + b, 0) / errors.length;
  const agreement = matches / set.cases.length;
  const outcome = {
    passed: mae <= 0.75 && agreement >= 0.8,
    rubric: rubric.label,
    mean_absolute_score_error: mae,
    verdict_agreement: agreement,
    set_hash: canonicalHash(set),
    reviewed_by: set.reviewed_by,
  };
  if (!outcome.passed) throw new Error(`judge calibration failed: ${JSON.stringify(outcome)}`);
  return outcome;
}

// Offline judgment pass over completed attempts of judged cases
export async function run(
  client: Client,
  transport: Transport,
  config: JudgeConfig,
  rubrics: Map<string, Rubric>,
  options: { study?: string; calibration?: string } = {},
): Promise<JudgeSummary> {
  if (!config.model.trim() || !config.provider.trim()) {
    throw new Error("configure judge.model and judge.provider explicitly");
  }
  const items = await pending(client, rubrics, options.study);
  const budget = new Budget(config.max_requests);
  const calibration = options.calibration
    ? await calibrate(client, transport, rubrics, options.calibration, budget)
    : null;
  const used = new Map<string, Set<string>>();
  for (const p of items) used.set(p.study, (used.get(p.study) ?? new Set()).add(p.rubric));

  let judged = 0;
  let cacheHits = 0;
  let unscored = 0;
  for (const p of items) {
    const rubric = rubrics.get(p.rubric)!;
    const studyCfg = studyConfig(config, rubrics, used.get(p.study)!);
    const frozen = canonicalHash(studyCfg);
    await client.put(`/v1/studies/${p.study}/judge_config`, { config: frozen });
    const hash = canonicalHash({ config: studyCfg, rubric: p.rubric, packet: p.packet, calibration });
    let response = await cached(client, hash);
    if (response) cacheHits++;
    else {
      if (budget.exhausted) break;
      const { result, records } = await call(transport, rubric, p.packet, budget);
      await logCalls(client, p.id, "run", rubric.label, records);
      response = result;
    }
    response.calibration = calibration;
    response.provisional = calibration?.passed !== true;
    if (response.verdict === "unscored") unscored++;
    const key = response.verdict === "unscored" ? `${hash}-${Date.now()}${process.hrtime.bigint()}` : hash;
    await client.post("/v1/judgments", {
      run_id: p.id,
      cache_key: key,
      rubric: rubric.label,
      config: studyCfg,
      response,
    });
    judged++;
  }
  return {
    judged, cached: cacheHits, unscored, requests: budget.used, calibration,
    provisional: calibration?.passed !== true,
  };
}
