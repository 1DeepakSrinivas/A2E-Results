// One outcome rule and the preregistered measures (docs/PREREGISTRATION.md in A2E).
// v_run_summary computes the same outcome in SQL; rows that carry it use it as is.
import { isExcluded, isOne, percentile, type Row } from "./util";

export type Outcome = "passed" | "failed" | "pending" | "excluded" | "unknown";
const OUTCOMES = new Set<Outcome>(["passed", "failed", "pending", "excluded", "unknown"]);

export function outcome(r: Row): Outcome {
  if (OUTCOMES.has(r.outcome)) return r.outcome;
  if (r.state === "interrupted" || isExcluded(r)) return "excluded";
  if (r.state != null && r.state !== "complete") return "unknown";
  if (isOne(r.pending) || r.verdict === "unscored") return "pending";
  if (r.status === "awaiting_judge" && r.verdict == null) return "pending";
  // The view's own passed flag wins over status
  if (r.passed != null) return isOne(r.passed) ? "passed" : "failed";
  if (r.status === "awaiting_judge") return r.verdict === "pass" ? "passed" : "failed";
  if (r.status === "success") return "passed";
  return r.status ? "failed" : "unknown";
}

export const isScored = (r: Row) => ["passed", "failed"].includes(outcome(r));
export const isPassed = (r: Row) => outcome(r) === "passed";
export const isFailed = (r: Row) => outcome(r) === "failed";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export interface Cost {
  per_success: number | null;
  covered: number;
  scored: number;
}

// Sum of a reading over the scored attempts that have it, per success among those attempts
function cost(scored: Row[], key: string, scale: number): Cost {
  const covered = scored.filter((r) => finite(r[key]));
  const passes = covered.filter(isPassed).length;
  return {
    per_success: passes ? total(covered.map((r) => r[key])) / scale / passes : null,
    covered: covered.length,
    scored: scored.length,
  };
}

export interface Measures {
  scored: number;
  successes: number;
  failures: number;
  success_rate: number | null;
  wall_covered: number;
  seconds_per_success: number | null;
  waste_share: number | null;
  parse_failure_share: number | null;
  peak_rss_bytes: number | null;
  cpu_seconds_per_success: Cost;
  energy_kind: "measured" | "modeled" | "mixed" | null;
  joules_per_success: Cost;
}

// Time measures need wall time on every scored attempt; CPU and energy report their coverage.
// Measured and modeled energy are never pooled: a mix gives no joules_per_success.
export function measures(rows: Row[]): Measures {
  const scored = rows.filter(isScored);
  const passes = scored.filter(isPassed);
  const failures = scored.filter(isFailed);
  const timed = scored.filter((r) => finite(r.wall_ms));
  const complete = timed.length === scored.length && scored.length > 0;
  const wall = total(timed.map((r) => r.wall_ms));
  const peaks = scored.map((r) => r.combined_peak_bytes).filter((v) => finite(v) && v > 0);
  const kinds = new Set(scored.filter((r) => finite(r.energy_j)).map((r) => (isOne(r.power_modeled) ? "modeled" : "measured")));
  const energy = cost(scored, "energy_j", 1);
  return {
    scored: scored.length,
    successes: passes.length,
    failures: failures.length,
    success_rate: scored.length ? passes.length / scored.length : null,
    wall_covered: timed.length,
    seconds_per_success: complete && passes.length ? wall / 1000 / passes.length : null,
    waste_share: complete && wall > 0 ? total(failures.map((r) => r.wall_ms)) / wall : null,
    parse_failure_share: failures.length
      ? failures.filter((r) => r.failure_class === "parse_failure").length / failures.length
      : null,
    peak_rss_bytes: peaks.length ? Math.max(...peaks) : null,
    cpu_seconds_per_success: cost(scored, "cpu_time_ms", 1000),
    energy_kind: kinds.size > 1 ? "mixed" : ((kinds.values().next().value as "measured" | "modeled") ?? null),
    joules_per_success: kinds.size > 1 ? { ...energy, per_success: null } : energy,
  };
}

// Share of judged attempts whose verdict matches the deterministic checks, over attempts with both.
// The judge sees only attempts whose checks already passed, so a fail verdict is a disagreement.
export function judgeAgreement(rows: Row[], checks: Row[]) {
  const byRun = new Map<string, Row[]>();
  for (const c of checks) byRun.set(c.run_id, [...(byRun.get(c.run_id) ?? []), c]);
  const both = rows.filter((r) => ["pass", "fail", "partial"].includes(r.verdict) && byRun.has(r.id));
  const agree = both.filter((r) => (r.verdict === "pass") === byRun.get(r.id)!.every((c) => isOne(c.passed)));
  return { runs: both.length, agree: agree.length, rate: both.length ? agree.length / both.length : null };
}

export type Verdict = "equivalent" | "differs" | "inconclusive";
export type Conclusion = "model is the limit" | "harness matters" | "inconclusive";

export interface VariantTest {
  variant: string;
  cells: number;
  cases: number;
  ratio: number | null;
  interval: [number, number] | null;
  never_succeeds: boolean;
  verdict: Verdict;
}

interface Pair {
  wall: number;
  wins: number;
}
type Cell = { base: Pair; other: Pair }[];

const deviceOf = (r: Row) => r.device ?? "unknown";
const cellKey = (r: Row) => JSON.stringify([deviceOf(r), r.model, r.context, r.category]);

function pairs(rows: Row[]): Map<string, Pair> {
  const out = new Map<string, Pair>();
  for (const r of rows) {
    const p = out.get(r.case_id) ?? { wall: 0, wins: 0 };
    p.wall += r.wall_ms;
    p.wins += isPassed(r) ? 1 : 0;
    out.set(r.case_id, p);
  }
  return out;
}

// seconds_per_success of the variant over the baseline on one cell's cases
function cellRatio(cases: Cell): number {
  const sum = (f: (c: Cell[number]) => number) => total(cases.map(f));
  const baseWins = sum((c) => c.base.wins), otherWins = sum((c) => c.other.wins);
  if (!baseWins && !otherWins) return Number.NaN;
  if (!otherWins) return Number.POSITIVE_INFINITY;
  if (!baseWins) return 0;
  return (sum((c) => c.other.wall) / otherWins) / (sum((c) => c.base.wall) / baseWins);
}

// Geometric mean over cells; cells where neither side succeeds carry no ratio
function geometric(ratios: number[]): number {
  const usable = ratios.filter((x) => !Number.isNaN(x));
  if (!usable.length) return Number.NaN;
  if (usable.includes(Number.POSITIVE_INFINITY) && usable.includes(0)) return Number.NaN;
  return Math.exp(total(usable.map(Math.log)) / usable.length);
}

function verdict(ratio: number, interval: [number, number] | null, neverSucceeds: boolean, margin: number): Verdict {
  if (neverSucceeds) return "differs";
  if (!interval || Number.isNaN(ratio)) return "inconclusive";
  const [lo, hi] = interval, upper = 1 + margin, lower = 1 / upper;
  if (lo >= lower && hi <= upper) return "equivalent";
  if (hi < lower || lo > upper) return "differs";
  return "inconclusive";
}

function conclude(verdicts: Verdict[]): Conclusion | null {
  if (!verdicts.length) return null;
  if (verdicts.some((v) => v === "differs")) return "harness matters";
  return verdicts.every((v) => v === "equivalent") ? "model is the limit" : "inconclusive";
}

const sd = (xs: number[]) => {
  const m = total(xs) / xs.length;
  return Math.sqrt(total(xs.map((x) => (x - m) ** 2)) / (xs.length - 1));
};

export interface Equivalence {
  baseline: string;
  margin: number;
  level: number;
  variants: VariantTest[];
  conclusion: Conclusion | null;
  noise: {
    cells: number;
    median_sd: number | null;
    sufficient: boolean | null;
    margin: number | null;
    variants: { variant: string; verdict: Verdict }[];
    conclusion: Conclusion | null;
  };
}

// H1 decision rule: per variant, the geometric mean over cells (device, model, context, category)
// of the seconds_per_success ratio on shared cases, with a percentile interval from resampling
// cases within cells. Rows need `device` set to the study's device.
export function equivalence(
  rows: Row[],
  { baseline = "autonomous", margin = 0.1, level = 0.9, resamples = 2000 } = {},
): Equivalence {
  const scored = rows.filter((r) => r.phase === "measured" && isScored(r) && finite(r.wall_ms));
  const byVariant = new Map<string, Row[]>();
  for (const r of scored) byVariant.set(r.variant, [...(byVariant.get(r.variant) ?? []), r]);
  const cellsOf = (rs: Row[]) => {
    const out = new Map<string, Row[]>();
    for (const r of rs) out.set(cellKey(r), [...(out.get(cellKey(r)) ?? []), r]);
    return out;
  };
  const base = cellsOf(byVariant.get(baseline) ?? []);
  const tests = [...byVariant.keys()]
    .filter((v) => v !== baseline)
    .sort()
    .map((variant) => {
      const cells: Cell[] = [];
      for (const [key, rs] of cellsOf(byVariant.get(variant)!)) {
        const a = pairs(base.get(key) ?? []), b = pairs(rs);
        const shared = [...b.keys()].filter((id) => a.has(id)).sort();
        if (shared.length) cells.push(shared.map((id) => ({ base: a.get(id)!, other: b.get(id)! })));
      }
      const ratios = cells.map(cellRatio);
      const ratio = geometric(ratios);
      let seed = 42;
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      const draws: number[] = [];
      for (let i = 0; cells.length && i < resamples; i++) {
        const g = geometric(cells.map((c) => cellRatio(c.map(() => c[Math.floor(random() * c.length)]))));
        if (!Number.isNaN(g)) draws.push(g);
      }
      const tail = (1 - level) / 2;
      const interval: [number, number] | null =
        draws.length >= resamples / 2 ? [percentile(draws, tail)!, percentile(draws, 1 - tail)!] : null;
      const neverSucceeds = ratios.some((x) => x === Number.POSITIVE_INFINITY);
      return {
        variant,
        cells: cells.length,
        cases: total(cells.map((c) => c.length)),
        ratio: Number.isFinite(ratio) || ratio === 0 ? ratio : null,
        interval,
        never_succeeds: neverSucceeds,
        verdict: verdict(ratio, interval, neverSucceeds, margin),
      };
    });

  // Run-to-run spread of the baseline: sd of log seconds_per_success over repeats, per cell
  const spreads = [...base.values()].flatMap((rs) => {
    const repeats = new Map<number, Row[]>();
    for (const r of rs) repeats.set(r.repeat_index, [...(repeats.get(r.repeat_index) ?? []), r]);
    const logs = [...repeats.values()]
      .map((xs) => ({ wall: total(xs.map((r) => r.wall_ms)), wins: xs.filter(isPassed).length }))
      .filter((p) => p.wins > 0)
      .map((p) => Math.log(p.wall / p.wins));
    return logs.length > 1 ? [sd(logs)] : [];
  });
  const ordered = [...spreads].sort((a, b) => a - b), mid = ordered.length / 2;
  const medianSd = ordered.length
    ? ordered.length % 2 ? ordered[Math.floor(mid)] : (ordered[mid - 1] + ordered[mid]) / 2
    : null;
  const sufficient = medianSd === null ? null : Math.log(1 + margin) >= 2 * medianSd;
  const noiseMargin = sufficient === false ? Math.exp(2 * medianSd!) - 1 : null;
  const atNoise =
    noiseMargin === null
      ? []
      : tests.map((t) => ({
          variant: t.variant,
          verdict: verdict(t.ratio ?? Number.POSITIVE_INFINITY, t.interval, t.never_succeeds, noiseMargin),
        }));
  return {
    baseline,
    margin,
    level,
    variants: tests,
    conclusion: conclude(tests.map((t) => t.verdict)),
    noise: {
      cells: spreads.length,
      median_sd: medianSd,
      sufficient,
      margin: noiseMargin,
      variants: atNoise,
      conclusion: conclude(atNoise.map((v) => v.verdict)),
    },
  };
}
