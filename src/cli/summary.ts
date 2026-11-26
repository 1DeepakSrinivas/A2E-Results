import { clusterInterval, flips, pairedInterval } from "./stats";
import { isPassed, isScored, outcome } from "./outcome";
import { isOne, mean, type Row } from "./util";

export interface Overall {
  model: string;
  variant: string;
  context: number;
  categories: number;
  macro_success: number | null;
  pooled_success: number | null;
  milestone_score: number | null;
  abstention_rate: number | null;
  attempted_per_expected: number | null;
}

export interface Comparison {
  model: string;
  context: number;
  baseline: string;
  variant: string;
  tasks: number;
  difference: number | null;
  paired_bootstrap_95: [number, number] | null;
  lost: string[];
  gained: string[];
}

export interface GroupSummary {
  group: Row;
  attempts: number;
  scored: number;
  successes: number;
  unscored: number;
  excluded: number;
  success_rate: number | null;
  milestone_sum: number;
  milestone_n: number;
  milestone_score: number | null;
  abstained: number;
  abstain_n: number;
  attempted_calls: number;
  expected_calls: number;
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
export function summary(rows: Row[]): {
  groups: GroupSummary[];
  overall: Overall[];
  comparisons: Comparison[];
  interval_method: string;
} {
  const groups = new Map<string, Row[]>();
  for (const r of rows.filter((x) => x.phase === "measured" && x.state === "complete")) {
    const key = JSON.stringify({ category: r.category, context: r.context, model: r.model, study: r.study, variant: r.variant });
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: GroupSummary[] = [];
  for (const [key, rs] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    let successes = 0;
    let unscored = 0;
    let excluded = 0;
    let calls = 0;
    let toolCalls = 0;
    let milestoneSum = 0;
    let milestoneN = 0;
    let abstained = 0;
    let abstainN = 0;
    let attempted = 0;
    let expected = 0;
    let retrieved = 0;
    let retrievalScored = 0;
    let peak: number | null = null;
    const statuses: Record<string, number> = {};
    const times: number[] = [];
    const perTask = new Map<string, number[]>();
    for (const r of rs) {
      const o = outcome(r);
      if (o === "excluded" || o === "unknown") excluded++;
      else if (o === "pending") unscored++;
      else {
        const pass = o === "passed";
        if (pass) successes++;
        const id = r.case_id ?? "";
        perTask.set(id, [...(perTask.get(id) ?? []), pass ? 1 : 0]);
        if (typeof r.milestone_score === "number") {
          milestoneSum += r.milestone_score;
          milestoneN++;
        }
        if (r.abstained === 0 || r.abstained === 1 || typeof r.abstained === "boolean") {
          abstainN++;
          if (isOne(r.abstained)) abstained++;
        }
        if (typeof r.attempted_calls === "number" && typeof r.expected_calls === "number") {
          attempted += r.attempted_calls;
          expected += r.expected_calls;
        }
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
      scored: rs.length - unscored - excluded,
      successes,
      unscored,
      excluded,
      success_rate: rs.length > unscored + excluded ? successes / (rs.length - unscored - excluded) : null,
      milestone_sum: milestoneSum,
      milestone_n: milestoneN,
      milestone_score: milestoneN > 0 ? milestoneSum / milestoneN : null,
      abstained,
      abstain_n: abstainN,
      attempted_calls: attempted,
      expected_calls: expected,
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
    overall: overall(out),
    comparisons: compare(rows),
    interval_method:
      "Percentile bootstrap over task-level mean success, 2000 seeded resamples; unavailable below 2 unique tasks. Repeats are clustered by task. Infrastructure failures and interrupted attempts are excluded from the rate.",
  };
}

// Macro success (unweighted mean over categories), pooled success, mean milestone score, abstention rate and attempted calls per expected call, per model, variant and context
export function overall(groups: GroupSummary[]): Overall[] {
  const map = new Map<string, GroupSummary[]>();
  for (const g of groups) {
    const key = JSON.stringify([g.group.model, g.group.variant, g.group.context]);
    map.set(key, [...(map.get(key) ?? []), g]);
  }
  return [...map].map(([key, gs]) => {
    const [model, variant, context] = JSON.parse(key);
    const scored = gs.reduce((a, g) => a + g.scored, 0);
    const passes = gs.reduce((a, g) => a + g.successes, 0);
    const rates = gs.flatMap((g) => (g.success_rate === null ? [] : [g.success_rate]));
    const sum = (f: (g: GroupSummary) => number) => gs.reduce((a, g) => a + f(g), 0);
    const milestoneN = sum((g) => g.milestone_n);
    const expected = sum((g) => g.expected_calls);
    const abstainN = sum((g) => g.abstain_n);
    return {
      model, variant, context,
      categories: rates.length,
      macro_success: mean(rates),
      pooled_success: scored > 0 ? passes / scored : null,
      milestone_score: milestoneN > 0 ? sum((g) => g.milestone_sum) / milestoneN : null,
      abstention_rate: abstainN > 0 ? sum((g) => g.abstained) / abstainN : null,
      attempted_per_expected: expected > 0 ? sum((g) => g.attempted_calls) / expected : null,
    };
  });
}

// Paired comparison of each variant against the baseline variant on the tasks both ran, per model and context
export function compare(rows: Row[]): Comparison[] {
  const rates = new Map<string, Map<string, Map<string, number[]>>>();
  for (const r of rows) {
    if (r.phase !== "measured" || !isScored(r)) continue;
    const condition = JSON.stringify([r.study, r.model, r.context]);
    const byVariant = rates.get(condition) ?? new Map<string, Map<string, number[]>>();
    const byTask = byVariant.get(r.variant) ?? new Map<string, number[]>();
    const id = r.case_id ?? "";
    byTask.set(id, [...(byTask.get(id) ?? []), isPassed(r) ? 1 : 0]);
    byVariant.set(r.variant, byTask);
    rates.set(condition, byVariant);
  }
  const out: Comparison[] = [];
  for (const [condition, byVariant] of [...rates].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [, model, context] = JSON.parse(condition);
    const names = [...byVariant.keys()].sort();
    const baseline = names.includes("autonomous") ? "autonomous" : names[0];
    for (const variant of names.filter((n) => n !== baseline)) {
      const [a, b] = [byVariant.get(baseline)!, byVariant.get(variant)!];
      const tasks = [...a.keys()].filter((t) => b.has(t)).sort();
      const mu = (m: Map<string, number[]>) => tasks.map((t) => mean(m.get(t)!)!);
      const [ra, rb] = [mu(a), mu(b)];
      const { lost, gained } = flips(tasks, ra, rb);
      out.push({
        model, context, baseline, variant,
        tasks: tasks.length,
        difference: tasks.length ? mean(rb.map((x, i) => x - ra[i])) : null,
        paired_bootstrap_95: pairedInterval(ra, rb),
        lost, gained,
      });
    }
  }
  return out;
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
