import { clusterInterval } from "./stats";
import { isOne, type Row } from "./util";

export interface GroupSummary {
  group: Row;
  attempts: number;
  scored: number;
  successes: number;
  unscored: number;
  success_rate: number | null;
  task_bootstrap_95: [number, number] | null;
  unique_tasks: number;
  retrieval_successes: number;
  retrieval_scored: number;
  model_calls: number;
  tool_invocations: number;
  combined_peak_bytes: number | null;
  median_wall_ms: number | null;
  p95_wall_ms: number | null;
  statuses: Record<string, number>;
}

// Measured attempts grouped by experiment condition
export function summary(rows: Row[]): { groups: GroupSummary[]; interval_method: string } {
  const groups = new Map<string, Row[]>();
  for (const r of rows.filter((x) => x.phase === "measured" && x.state === "complete")) {
    const key = JSON.stringify({ category: r.category, context: r.context, model: r.model, study: r.study, variant: r.variant });
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: GroupSummary[] = [];
  for (const [key, rs] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    let successes = 0;
    let unscored = 0;
    let calls = 0;
    let toolCalls = 0;
    let retrieved = 0;
    let retrievalScored = 0;
    let peak: number | null = null;
    const statuses: Record<string, number> = {};
    const times: number[] = [];
    const perTask = new Map<string, number[]>();
    for (const r of rs) {
      if (isOne(r.pending)) unscored++;
      else {
        const pass = isOne(r.passed);
        if (pass) successes++;
        const id = r.case_id ?? "";
        perTask.set(id, [...(perTask.get(id) ?? []), pass ? 1 : 0]);
      }
      const status = r.status ?? "unknown";
      statuses[status] = (statuses[status] ?? 0) + 1;
      if (typeof r.wall_ms === "number") times.push(r.wall_ms);
      calls += r.model_calls ?? 0;
      toolCalls += r.tool_invocations ?? 0;
      if (typeof r.combined_peak_bytes === "number" && r.combined_peak_bytes > 0) {
        peak = Math.max(peak ?? 0, r.combined_peak_bytes);
      }
      if (typeof r.retrieval_success === "number") {
        retrievalScored++;
        retrieved += r.retrieval_success;
      }
    }
    times.sort((a, b) => a - b);
    const rates = [...perTask.values()].map((a) => a.reduce((x, y) => x + y, 0) / a.length);
    out.push({
      group: JSON.parse(key),
      attempts: rs.length,
      scored: rs.length - unscored,
      successes,
      unscored,
      success_rate: rs.length > unscored ? successes / (rs.length - unscored) : null,
      task_bootstrap_95: clusterInterval(rates),
      unique_tasks: rates.length,
      retrieval_successes: retrieved,
      retrieval_scored: retrievalScored,
      model_calls: calls,
      tool_invocations: toolCalls,
      combined_peak_bytes: peak,
      median_wall_ms: times[Math.floor(times.length / 2)] ?? null,
      p95_wall_ms: times[Math.max(Math.ceil(times.length * 0.95), 1) - 1] ?? null,
      statuses,
    });
  }
  return {
    groups: out,
    interval_method:
      "Percentile bootstrap over task-level mean success, 2000 seeded resamples; unavailable below 2 unique tasks. Repeats are clustered by task.",
  };
}

// One CSV row per attempt with every flat column
export function toCsv(rows: Row[]): string {
  const columns = rows.length ? Object.keys(rows[0]) : [];
  const cellText = (v: unknown) => {
    if (v === null || v === undefined) return "";
    if (typeof v === "string") return `"${v.replaceAll('"', '""')}"`;
    return String(v);
  };
  return [columns.join(","), ...rows.map((r) => columns.map((c) => cellText(r[c])).join(","))].join("\n") + "\n";
}
