import { describe, expect, test } from "bun:test";
import { equivalence, judgeAgreement, measures } from "../../src/cli/outcome";

const row = (over: Record<string, unknown>) => ({
  phase: "measured", state: "complete", model: "m", context: 2048, category: "chain", device: "mac",
  variant: "autonomous", repeat_index: 0, case_id: "c", outcome: "passed", wall_ms: 1000, ...over,
});

describe("preregistered measures", () => {
  test("time, waste, parse failures, memory and per-success costs with coverage", () => {
    const m = measures([
      row({ wall_ms: 1000, cpu_time_ms: 500, energy_j: 4, combined_peak_bytes: 10 }),
      row({ outcome: "failed", failure_class: "parse_failure", wall_ms: 2000, cpu_time_ms: 1500, combined_peak_bytes: 30 }),
      row({ outcome: "failed", failure_class: "bad_answer", wall_ms: 1000, energy_j: 2 }),
      row({ outcome: "passed", wall_ms: 0, cpu_time_ms: 0 }),
      row({ outcome: "pending", wall_ms: 99999, energy_j: 999 }),
      row({ outcome: "excluded", wall_ms: 99999 }),
    ]);
    expect(m).toMatchObject({
      scored: 4, successes: 2, failures: 2, success_rate: 0.5,
      seconds_per_success: 2, waste_share: 0.75, parse_failure_share: 0.5, peak_rss_bytes: 30,
      cpu_seconds_per_success: { per_success: 1, covered: 3, scored: 4 },
      energy_kind: "measured",
      joules_per_success: { per_success: 6, covered: 2, scored: 4 },
    });
  });

  test("no time per success without wall time on every scored attempt, and no pooled energy kinds", () => {
    const m = measures([row({ energy_j: 1 }), row({ wall_ms: null, energy_j: 1, power_modeled: 1 })]);
    expect(m.seconds_per_success).toBeNull();
    expect(m.waste_share).toBeNull();
    expect(m.energy_kind).toBe("mixed");
    expect(m.joules_per_success.per_success).toBeNull();
  });
});

describe("judge agreement", () => {
  test("counts attempts with both a verdict and checks", () => {
    const rows = [
      { id: "a", verdict: "pass" }, { id: "b", verdict: "fail" }, { id: "c", verdict: "partial" },
      { id: "d", verdict: "pass" }, { id: "e", verdict: "unscored" },
    ];
    const checks = [
      { run_id: "a", passed: 1 }, { run_id: "b", passed: 1 }, { run_id: "c", passed: 0 }, { run_id: "e", passed: 1 },
    ];
    expect(judgeAgreement(rows, checks)).toEqual({ runs: 3, agree: 2, rate: 2 / 3 });
  });
});

describe("H1 equivalence", () => {
  // Three repeats of `cases` cases in two categories, with a per-variant time factor and noise
  const study = (variants: Record<string, (c: number, rep: number) => { wall: number; pass: boolean }>, cases = 8) =>
    Object.entries(variants).flatMap(([variant, f]) =>
      ["chain", "single"].flatMap((category) =>
        Array.from({ length: cases }, (_, c) =>
          [0, 1, 2].map((rep) => {
            const { wall, pass } = f(c, rep);
            return row({ variant, category, case_id: `${category}-${c}`, repeat_index: rep, wall_ms: wall, outcome: pass ? "passed" : "failed" });
          }),
        ).flat(),
      ),
    );
  const base = (c: number, rep: number) => ({ wall: 1000 + 10 * c + rep, pass: true });

  test("the same cost is equivalent and the model is the limit", () => {
    const e = equivalence(study({ autonomous: base, guided: (c, r) => ({ wall: base(c, r).wall * 1.01, pass: true }) }));
    expect(e.variants).toHaveLength(1);
    expect(e.variants[0]).toMatchObject({ variant: "guided", cells: 2, cases: 16, verdict: "equivalent" });
    expect(e.variants[0].ratio!).toBeCloseTo(1.01, 5);
    expect(e.conclusion).toBe("model is the limit");
    expect(e.noise.sufficient).toBe(true);
  });

  test("twice the cost differs and the harness matters", () => {
    const e = equivalence(study({ autonomous: base, filter: (c, r) => ({ wall: base(c, r).wall * 2, pass: true }) }));
    expect(e.variants[0].verdict).toBe("differs");
    expect(e.variants[0].interval![0]).toBeGreaterThan(1.1);
    expect(e.conclusion).toBe("harness matters");
  });

  test("a variant that never succeeds where the baseline does differs", () => {
    const e = equivalence(study({ autonomous: base, repair: (c, r) => ({ wall: base(c, r).wall, pass: false }) }));
    expect(e.variants[0]).toMatchObject({ never_succeeds: true, ratio: null, verdict: "differs" });
  });

  test("a noisy baseline also reports the verdict at twice the noise", () => {
    const noisy = (c: number, rep: number) => ({ wall: 1000 * [1, 1.3, 0.75][rep] + c, pass: true });
    const e = equivalence(study({ autonomous: noisy, guided: noisy }));
    expect(e.noise.sufficient).toBe(false);
    expect(e.noise.margin!).toBeGreaterThan(0.1);
    expect(e.noise.variants).toEqual([{ variant: "guided", verdict: "equivalent" }]);
  });
});
