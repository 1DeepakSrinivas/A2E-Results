import type { Client } from "../client";
import { clusterInterval } from "../stats";
import { isFailed, outcome } from "../outcome";
import { column, isOne, type Row } from "../util";

export interface Group {
  model: string;
  variant: string;
  context: number;
  idx: number[];
  scored: number;
  passes: number;
  pending: number;
  excluded: number;
  rate: number | null;
  ci: [number, number] | null;
}

export interface Timeline {
  runId: string;
  label: string;
  seconds: number[];
  harnessMb: number[];
  inferenceMb: number[];
  temperatureC: (number | null)[];
}

export interface FailedAttempt {
  id: string;
  caseId: string;
  model: string;
  variant: string;
  status: string;
  reason: string;
  class: string;
  checks: string[];
  calls: string[];
}

export interface Report {
  study: string;
  createdAt: string;
  definition: Row;
  rows: Row[];
  groups: Group[];
  models: string[];
  loads: Row[];
  judgeCalls: Row | null;
  calibrationCalls: Row | null;
  calibration: boolean | null;
  failed: FailedAttempt[];
  timeline: Timeline | null;
  memoryLimitMb: number | null;
}

export const groupRows = (g: Group, all: Row[]) => g.idx.map((i) => all[i]);
export const manyContexts = (r: Report) => new Set(r.groups.map((g) => g.context)).size > 1;
export const groupLabel = (g: Group, many: boolean) => (many ? `${g.variant} @${g.context}` : g.variant);
export const rowLabel = (r: Report, g: Group) => `${g.model} · ${groupLabel(g, manyContexts(r))}`;
export const modelIndex = (r: Report, model: string) => Math.max(r.models.indexOf(model), 0);

// Counter at the end of a load id, e.g. 10 for "<study12>-load-10"
export const loadNumber = (id: string) => Number(id.match(/(\d+)$/)?.[1] ?? 0);

function suiteOrder(definition: Row, key: string, field?: string): string[] {
  const list: unknown[] = definition?.suite?.[key] ?? [];
  return list
    .map((v) => (field ? (v as Row)?.[field] : v))
    .filter((v): v is string => typeof v === "string");
}

export function groupAttempts(rows: Row[], definition: Row): { groups: Group[]; models: string[] } {
  const models = suiteOrder(definition, "models");
  const variants = suiteOrder(definition, "variants", "name");
  const position = (list: string[], x: string) => {
    const i = list.indexOf(x);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const map = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const key = JSON.stringify([r.model ?? "", r.variant ?? "", r.context ?? 0]);
    map.set(key, [...(map.get(key) ?? []), i]);
  });
  const groups: Group[] = [];
  for (const [key, idx] of [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const [model, variant, context] = JSON.parse(key) as [string, string, number];
    const perTask = new Map<string, number[]>();
    let scored = 0;
    let passes = 0;
    let pending = 0;
    let excluded = 0;
    for (const i of idx) {
      const r = rows[i];
      const o = outcome(r);
      if (o === "excluded" || o === "unknown") {
        excluded++;
        continue;
      }
      if (o === "pending") {
        pending++;
        continue;
      }
      scored++;
      const pass = o === "passed";
      if (pass) passes++;
      perTask.set(r.case_id ?? "", [...(perTask.get(r.case_id ?? "") ?? []), pass ? 1 : 0]);
    }
    const rates = [...perTask.values()].map((a) => a.reduce((x, y) => x + y, 0) / a.length);
    groups.push({
      model, variant, context, idx, scored, passes, pending, excluded,
      rate: scored > 0 ? passes / scored : null,
      ci: clusterInterval(rates),
    });
  }
  groups.sort((a, b) =>
    position(models, a.model) - position(models, b.model) ||
    position(variants, a.variant) - position(variants, b.variant) ||
    a.context - b.context);
  const order = [...models];
  for (const g of groups) if (!order.includes(g.model)) order.push(g.model);
  return { groups, models: order };
}

function aggregate(rows: Row[]): Row | null {
  if (!rows.length) return null;
  const sum = (key: string) => column(rows, key).reduce((a, b) => a + b, 0);
  return {
    calls: rows.length,
    ok: sum("ok"),
    prompt_tokens: sum("prompt_tokens"),
    completion_tokens: sum("completion_tokens"),
    cost: sum("cost"),
    mean_wall_ms: sum("wall_ms") / rows.length,
  };
}

async function timelineOf(client: Client, rows: Row[], run?: string): Promise<Timeline | null> {
  let chosen: Row | undefined;
  if (run) {
    chosen = rows.find((r) => r.id === run);
    if (!chosen) throw new Error("run is not a measured attempt of this study");
  } else {
    chosen = rows
      .filter((r) => (r.sample_count ?? 0) > 0)
      .reduce<Row | undefined>((best, r) => (!best || (r.wall_ms ?? 0) > (best.wall_ms ?? 0) ? r : best), undefined);
  }
  if (!chosen) return null;
  const samples = await client.all("/v1/samples", { run_id: chosen.id });
  if (!samples.length) return null;
  samples.sort((a, b) => a.idx - b.idx);
  const mb = (s: Row, k: string) => (s[k] ?? 0) / 1_048_576;
  return {
    runId: chosen.id,
    label: `${chosen.case_id} · ${chosen.model} · ${chosen.variant}`,
    seconds: samples.map((s) => (s.t_ms ?? 0) / 1000),
    harnessMb: samples.map((s) => mb(s, "harness_bytes")),
    inferenceMb: samples.map((s) => mb(s, "inference_bytes")),
    temperatureC: samples.map((s) => (typeof s.temperature_c === "number" ? s.temperature_c : null)),
  };
}

export async function loadReport(client: Client, studyPrefix?: string, run?: string): Promise<Report> {
  const studies = await client.all("/v1/studies");
  const matching = studies
    .filter((s) => s.id.startsWith(studyPrefix ?? ""))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  if (!matching.length) throw new Error("no study found; run a suite first");
  const head = matching[0];
  const id: string = head.id;
  const definition = JSON.parse(head.definition ?? "{}");
  const rows = (await client.all("/v1/views/v_run_summary", { study: id, light: 1 }))
    .filter((r) => r.phase === "measured" && r.state === "complete");
  const { groups, models } = groupAttempts(rows, definition);
  const loads = (await client.all("/v1/model_loads", { study: id })).sort((a, b) => loadNumber(a.id) - loadNumber(b.id));
  const runIds = new Set(rows.map((r) => r.id));
  const runCalls = (await client.all("/v1/judge_calls", { purpose: "run" })).filter((c) => runIds.has(c.run_id));
  const calibrationCalls = await client.all("/v1/judge_calls", { purpose: "calibration" });
  const judged = rows.filter((r) => r.verdict != null);
  const calibration = judged.length ? judged.every((r) => !isOne(r.provisional)) : null;

  const failed: FailedAttempt[] = [];
  for (const r of rows.filter(isFailed)) {
    const [checks, calls] = await Promise.all([
      client.all("/v1/checks", { run_id: r.id }),
      client.all("/v1/tool_calls", { run_id: r.id }),
    ]);
    failed.push({
      id: r.id, caseId: r.case_id ?? "", model: r.model ?? "", variant: r.variant ?? "",
      status: r.status ?? "", reason: r.reason ?? "", class: r.failure_class ?? "",
      checks: checks.filter((c) => !isOne(c.passed)).sort((a, b) => a.idx - b.idx).map((c) => c.label),
      calls: calls.sort((a, b) => a.idx - b.idx).map((c) => c.tool + (isOne(c.ok) ? "" : " (failed)")),
    });
  }
  return {
    study: id,
    createdAt: head.created_at ?? "",
    definition,
    rows,
    groups,
    models,
    loads,
    judgeCalls: aggregate(runCalls),
    calibrationCalls: aggregate(calibrationCalls),
    calibration,
    failed,
    timeline: await timelineOf(client, rows, run),
    memoryLimitMb: definition?.runtime?.memory_limit_mb ?? null,
  };
}
