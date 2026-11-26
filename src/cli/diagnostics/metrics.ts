import { isExcluded, isOne, mean, percentile, type Row } from "../util";

export interface Study {
  id: string;
  definition: Row;
  created?: string;
  rows: Row[];
  cases?: Row[];
  loads?: Row[];
  checks?: Row[];
  samples?: Row[];
  turns?: Row[];
  calls?: Row[];
}
export const finite = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x);
export const value = (x: unknown): number | null => (finite(x) ? x : null);
export const nonnegative = (x: unknown): number | null =>
  finite(x) && x >= 0 ? x : null;
export const positive = (x: unknown): number | null =>
  finite(x) && x > 0 ? x : null;
export const avg = (xs: (number | null)[]) => mean(xs.filter(finite));
export const max = (xs: (number | null)[]) =>
  xs.some(finite) ? Math.max(...xs.filter(finite)) : null;
export const ratio = (a: number | null, b: number | null) =>
  a !== null && b !== null && b > 0 ? a / b : null;
export const sumComplete = (xs: (number | null)[]) =>
  xs.length > 0 && xs.every(finite) ? xs.reduce((a, b) => a + b, 0) : null;
export const groups = <T>(xs: T[], key: (x: T) => string): [string, T[]][] => {
  const map = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const bucket = map.get(k) ?? [];
    bucket.push(x);
    map.set(k, bucket);
  }
  return [...map].sort(([a], [b]) => a.localeCompare(b));
};
export const condition = (r: Row) =>
  JSON.stringify([r.model, r.variant, r.context, r.mode]);
export const conditionLabel = (r: Row) =>
  `${r.model} / ${r.variant}${r.context ? ` / ${r.context}` : ""}${r.mode && r.mode !== r.variant ? ` (${r.mode})` : ""}`;

export function latestMeasured(rows: Row[]): Row[] {
  const latest = new Map<string, Row>();
  for (const r of rows) {
    const key = JSON.stringify([r.study, r.job ?? r.id]);
    const old = latest.get(key);
    if (!old || (r.attempt ?? 0) > (old.attempt ?? 0)) latest.set(key, r);
  }
  return [...latest.values()].filter((r) => r.phase === "measured");
}
export function outcome(
  r: Row,
): "passed" | "failed" | "pending" | "excluded" | "unknown" {
  if (r.state === "interrupted" || isExcluded(r)) return "excluded";
  if (r.state !== "complete") return "unknown";
  // Same rule as v_run_summary: a provisional verdict is scored, and partial is a failure
  if (isOne(r.pending) || r.verdict === "unscored") return "pending";
  if (r.status === "awaiting_judge" && r.verdict == null) return "pending";
  if (
    r.status === "success" ||
    isOne(r.passed) ||
    (r.status === "awaiting_judge" && r.verdict === "pass")
  )
    return "passed";
  if (r.status || r.passed === 0 || r.passed === false) return "failed";
  return "unknown";
}

export interface SampleMetric {
  mean: number | null;
  peak: number | null;
  start: number | null;
  end: number | null;
  delta: number | null;
  samples: number;
  observedMs: number;
  coverage: number | null;
}
export function sampleMetric(
  samples: Row[],
  key: string,
  wall: number | null,
  gapMs: number,
): SampleMetric {
  const ordered = samples
    .filter(
      (s) => finite(s.t_ms) && s.t_ms >= 0 && (wall === null || s.t_ms <= wall),
    )
    .sort((a, b) => a.t_ms - b.t_ms);
  const valid = (s: Row) =>
    finite(s[key]) && (key === "temperature_c" || s[key] > 0);
  const points = ordered.filter(valid);
  let area = 0,
    duration = 0;
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1],
      b = ordered[i],
      dt = b.t_ms - a.t_ms;
    if (valid(a) && valid(b) && dt > 0 && dt <= gapMs) {
      area += (a[key] + b[key]) * 0.5 * dt;
      duration += dt;
    }
  }
  const start = points.length ? points[0][key] : null;
  const end = points.length ? points.at(-1)![key] : null;
  return {
    mean: duration > 0 ? area / duration : null,
    peak: max(points.map((s) => s[key])),
    start,
    end,
    delta:
      start !== null && end !== null && points.length > 1 ? end - start : null,
    samples: points.length,
    observedMs: duration,
    coverage: ratio(duration, wall),
  };
}

export function attempt(
  r: Row,
  s: Study,
  samples: Row[],
  calls: Row[],
  turns: Row[],
) {
  // Zero-duration legacy load failures are not observed task execution.
  const wall = positive(r.wall_ms);
  const observed =
    wall !== null ||
    samples.length > 0 ||
    positive(r.combined_peak_bytes) !== null ||
    positive(r.http_ms) !== null;
  const gap = Math.max(
    1000,
    (positive(s.definition.runtime?.sample_ms) ?? 500) * 3,
  );
  const enriched = samples.map((x) => ({
    ...x,
    combined_bytes:
      positive(x.harness_bytes) !== null && positive(x.inference_bytes) !== null
        ? x.harness_bytes + x.inference_bytes
        : null,
  }));
  const resources = Object.fromEntries(
    ["temperature_c", "harness_bytes", "inference_bytes", "combined_bytes"].map(
      (k) => [k, sampleMetric(enriched, k, wall, gap)],
    ),
  ) as Record<string, SampleMetric>;
  const peaks: Record<string, string> = {
    temperature_c: "peak_temperature_c",
    harness_bytes: "harness_peak_bytes",
    inference_bytes: "inference_peak_bytes",
    combined_bytes: "combined_peak_bytes",
  };
  for (const [k, field] of Object.entries(peaks))
    resources[k].peak = max([
      resources[k].peak,
      observed
        ? k === "temperature_c"
          ? value(r[field])
          : positive(r[field])
        : null,
    ]);
  const pref = observed ? nonnegative(r.prefill_ms) : null,
    decode = observed ? nonnegative(r.decode_ms) : null;
  const http = observed ? nonnegative(r.http_ms) : null;
  const inference = sumComplete([pref, decode]);
  const components = Object.fromEntries(
    [
      "http_ms",
      "template_ms",
      "tokenize_ms",
      "parse_ms",
      "validate_ms",
      "tool_ms",
      "tool_setup_ms",
      "harness_other_ms",
    ].map((k) => [k, observed ? nonnegative(r[k]) : null]),
  );
  const total = sumComplete(Object.values(components));
  const timingConsistent =
    total !== null &&
    wall !== null &&
    Math.abs(total - wall) <= Math.max(1, wall * 0.02);
  const fresh =
    finite(r.prompt_tokens) &&
    finite(r.cached_tokens) &&
    r.prompt_tokens >= r.cached_tokens
      ? r.prompt_tokens - r.cached_tokens
      : null;
  const duplicateCalls = calls.length
    ? calls.length -
      new Set(calls.map((c) => JSON.stringify([c.tool, c.arguments]))).size
    : null;
  return Object.assign({}, r, {
    outcome: outcome(r),
    passed: outcome(r) === "passed",
    pending: outcome(r) === "pending",
    observed,
    wall_ms: wall,
    resources,
    components,
    timingConsistent,
    inference_ms: inference,
    http_residual_ms:
      http !== null && inference !== null && http >= inference
        ? http - inference
        : null,
    decode_tokens_s: ratio(
      nonnegative(r.generated_tokens),
      decode === null ? null : decode / 1000,
    ),
    prefill_tokens_s: ratio(fresh, pref === null ? null : pref / 1000),
    cache_fraction: ratio(
      nonnegative(r.cached_tokens),
      positive(r.prompt_tokens),
    ),
    duplicate_calls: duplicateCalls,
    parse_failures: turns.length
      ? turns.filter((t) => Boolean(t.parse_error)).length
      : null,
    successful_tool_calls: calls.length
      ? calls.filter((c) => isOne(c.ok)).length
      : null,
    tools_observed: calls.length,
    turns_observed: turns.length,
  });
}
export type Attempt = ReturnType<typeof attempt>;
const quantile = (xs: (number | null)[], p: number) =>
  percentile(xs.filter(finite), p);
export function summarize(rows: Attempt[]) {
  const measured = rows.filter((r) => r.observed),
    scored = rows.filter((r) => ["passed", "failed"].includes(r.outcome));
  const success = rows.filter((r) => r.outcome === "passed"),
    failures = rows.filter((r) => r.outcome === "failed");
  const taskGroups = groups(rows, (r) => r.case_id);
  const balanced = (f: (r: Attempt) => number | null) =>
    avg(taskGroups.map(([, rs]) => avg(rs.map(f))));
  const resource = (key: string) => {
    const rs = measured.map((r) => r.resources[key]);
    return {
      mean: balanced((r) => (r.observed ? r.resources[key].mean : null)),
      meanPeak: balanced((r) => (r.observed ? r.resources[key].peak : null)),
      p95Peak: quantile(
        rs.map((r) => r.peak),
        0.95,
      ),
      maxPeak: max(rs.map((r) => r.peak)),
      meanDelta: balanced((r) => (r.observed ? r.resources[key].delta : null)),
      meanAttempts: rs.filter((r) => r.mean !== null).length,
      peakAttempts: rs.filter((r) => r.peak !== null).length,
      tasks: taskGroups.filter(([, ts]) =>
        ts.some((t) => t.observed && t.resources[key].mean !== null),
      ).length,
      observedMs: rs.reduce((n, x) => n + x.observedMs, 0),
      coverage: ratio(
        rs.reduce((n, x) => n + x.observedMs, 0),
        sumComplete(measured.map((r) => r.wall_ms)),
      ),
    };
  };
  const allCosts = rows.filter((r) => r.outcome !== "unknown");
  const costPerSuccess = ratio(
    sumComplete(allCosts.map((r) => r.wall_ms)),
    success.length,
  );
  const energy = (modeled: boolean) => {
    const xs = measured.filter((r) =>
      modeled
        ? isOne(r.power_modeled)
        : r.power_modeled === 0 || r.power_modeled === false,
    );
    const scopes = new Set(xs.map((r) => r.power_scope).filter(Boolean));
    const count = xs.filter((r) => nonnegative(r.energy_j) !== null).length;
    return {
      attempts: xs.length,
      available: count,
      scope: [...scopes],
      totalJ:
        scopes.size === 1
          ? sumComplete(xs.map((r) => nonnegative(r.energy_j)))
          : null,
      perSuccessJ:
        scopes.size === 1 && xs.length === rows.length
          ? ratio(
              sumComplete(xs.map((r) => nonnegative(r.energy_j))),
              success.length,
            )
          : null,
    };
  };
  return {
    attempts: rows.length,
    tasks: taskGroups.length,
    observed: measured.length,
    scored: scored.length,
    successes: success.length,
    failures: failures.length,
    pending: rows.filter((r) => r.outcome === "pending").length,
    provisional: rows.filter((r) => r.outcome !== "pending" && isOne(r.provisional) && r.verdict != null).length,
    excluded: rows.filter((r) => r.outcome === "excluded").length,
    unknown: rows.filter((r) => r.outcome === "unknown").length,
    successRate: balanced((r) =>
      r.outcome === "passed" ? 1 : r.outcome === "failed" ? 0 : null,
    ),
    completion: {
      medianMs: quantile(
        success.map((r) => r.wall_ms),
        0.5,
      ),
      p90Ms: quantile(
        success.map((r) => r.wall_ms),
        0.9,
      ),
      p95Ms: quantile(
        success.map((r) => r.wall_ms),
        0.95,
      ),
      timed: success.filter((r) => r.wall_ms !== null).length,
    },
    failureMedianMs: quantile(
      failures.map((r) => r.wall_ms),
      0.5,
    ),
    totalSecondsPerSuccess:
      costPerSuccess === null ? null : costPerSuccess / 1000,
    taskMeanWallMs: balanced((r) => r.wall_ms),
    components: Object.fromEntries(
      Object.keys(rows[0]?.components ?? {}).map((k) => [
        k,
        {
          meanMs: balanced((r) => r.components[k]),
          available: measured.filter((r) => r.components[k] !== null).length,
        },
      ]),
    ),
    inferenceParts: (() => {
      const complete = measured.filter(
        (r) =>
          r.wall_ms !== null &&
          nonnegative(r.prefill_ms) !== null &&
          nonnegative(r.decode_ms) !== null &&
          positive(r.http_ms) !== null &&
          r.prefill_ms + r.decode_ms <= r.http_ms,
      );
      const taskMean = (f: (r: Attempt) => number) =>
        avg(groups(complete, (r) => r.case_id).map(([, rs]) => avg(rs.map(f))));
      return {
        attempts: complete.length,
        prefillMs: taskMean((r) => r.prefill_ms),
        decodeMs: taskMean((r) => r.decode_ms),
        residualMs: taskMean((r) => r.http_ms - r.prefill_ms - r.decode_ms),
        inferenceWallShare: taskMean(
          (r) => (r.prefill_ms + r.decode_ms) / r.wall_ms!,
        ),
      };
    })(),
    telemetry: Object.fromEntries(
      [
        "available_min_bytes",
        "minor_faults",
        "major_faults",
        "argument_errors",
        "repairs",
        "milestone_score",
        "retrieval_success",
        "abstained",
      ].map((k) => [
        k,
        {
          mean: balanced((r) => (r.observed ? nonnegative(r[k]) : null)),
          available: measured.filter((r) => nonnegative(r[k]) !== null).length,
        },
      ]),
    ),
    validCallRate: balanced((r) =>
      r.observed
        ? ratio(nonnegative(r.valid_tool_calls), positive(r.tool_invocations))
        : null,
    ),
    callsPerExpected: balanced((r) =>
      r.observed
        ? ratio(nonnegative(r.attempted_calls), positive(r.expected_calls))
        : null,
    ),
    inferenceMeanMs: balanced((r) => r.inference_ms),
    decodeTokensS: balanced((r) => r.decode_tokens_s),
    prefillTokensS: balanced((r) => r.prefill_tokens_s),
    cacheFraction: balanced((r) => r.cache_fraction),
    modelCalls: balanced((r) => nonnegative(r.model_calls)),
    toolCalls: balanced((r) => nonnegative(r.tool_invocations)),
    repairs: balanced((r) => nonnegative(r.repairs)),
    argumentErrors: balanced((r) => nonnegative(r.argument_errors)),
    generatedTokens: balanced((r) => nonnegative(r.generated_tokens)),
    promptTokens: balanced((r) => nonnegative(r.prompt_tokens)),
    milestone: balanced((r) => value(r.milestone_score)),
    memoryExceeded: measured.filter((r) => isOne(r.memory_exceeded)).length,
    cpuSeconds: balanced((r) =>
      nonnegative(r.cpu_time_ms) === null ? null : r.cpu_time_ms / 1000,
    ),
    resources: Object.fromEntries(
      [
        "temperature_c",
        "harness_bytes",
        "inference_bytes",
        "combined_bytes",
      ].map((k) => [k, resource(k)]),
    ),
    measuredEnergy: energy(false),
    modeledEnergy: energy(true),
    repeatedTasks: taskGroups.filter(
      ([, xs]) =>
        xs.filter((r) => ["passed", "failed"].includes(r.outcome)).length > 1,
    ).length,
    mixedTasks: taskGroups.filter(
      ([, xs]) =>
        new Set(
          xs
            .filter((r) => ["passed", "failed"].includes(r.outcome))
            .map((r) => r.outcome),
        ).size > 1,
    ).length,
    deadline: [1, 5, 10, 30, 60, 120, 300, 600].map((seconds) => ({
      seconds,
      rate: balanced((r) =>
        ["passed", "failed"].includes(r.outcome) &&
        !(r.outcome === "passed" && r.wall_ms === null)
          ? r.outcome === "passed" &&
            r.wall_ms !== null &&
            r.wall_ms <= seconds * 1000
            ? 1
            : 0
          : null,
      ),
    })),
  };
}
