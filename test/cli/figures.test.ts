import { describe, expect, test } from "bun:test";
import { ending, endingLabel, figures } from "../../src/cli/diagnostics/figures";
import { explore, fit, relations, spearman } from "../../src/cli/diagnostics/explore";
import type { Attempt, Study } from "../../src/cli/diagnostics/metrics";

const row = (id: string, extra: Record<string, unknown>) =>
  ({
    id,
    model: "m",
    variant: "autonomous",
    context: 2048,
    mode: "autonomous",
    case_id: `case-${id}`,
    category: "simple",
    outcome: "failed",
    observed: true,
    status: "model_failure",
    failure_class: "bad_answer",
    reason: "outcome_check_failed",
    expected_calls: 1,
    attempted_calls: 0,
    valid_tool_calls: 0,
    wall_ms: 30000,
    prefill_ms: 20000,
    decode_ms: 8000,
    generated_tokens: 30,
    prefill_tokens_s: 12,
    decode_tokens_s: 4,
    inference_peak_bytes: 400 * 1048576,
    harness_peak_bytes: 30 * 1048576,
    major_faults: 0,
    cpu_time_ms: 90000,
    resources: {
      combined_bytes: { mean: 430 * 1048576, peak: 440 * 1048576 },
      temperature_c: { mean: 57, peak: 58 },
      harness_bytes: { mean: null, peak: null },
      inference_bytes: { mean: null, peak: null },
    },
    ...extra,
  }) as unknown as Attempt;

describe("explanatory figures", () => {
  const rows = [
    row("a", { outcome: "passed", status: "success", failure_class: null, attempted_calls: 1, valid_tool_calls: 1 }),
    row("b", {}),
    row("c", { status: "resource_limit", failure_class: "resource_limit", reason: "operation timed out", prefill_ms: null, decode_ms: null, generated_tokens: null }),
    row("d", { outcome: "excluded", observed: false, status: "infrastructure_failure", reason: "model_stalled: skipped", wall_ms: null }),
  ];
  const study: Study = {
    id: "s",
    definition: { suite: { name: "suite" }, device: "pi3bplus", total_memory_bytes: 951386112 },
    rows: [],
    turns: [
      { run_id: "a", idx: 0, raw_text: "call", parse_status: "call" },
      { run_id: "a", idx: 1, raw_text: "done", parse_status: "final" },
      { run_id: "b", idx: 0, raw_text: "no", parse_status: "final" },
      { run_id: "c", idx: 0, raw_text: "", parse_status: "pending" },
    ],
    calls: [{ run_id: "a", ok: 1 }],
    checks: [
      { run_id: "a", kind: "answer", passed: 1 },
      { run_id: "b", kind: "answer", passed: 0 },
    ],
  };

  test("a limit is kept apart from a wrong result and from an attempt that did not run", () => {
    expect(rows.map(ending)).toEqual(["passed", "wrong", "budget", "notrun"]);
    expect(rows.map(endingLabel)).toEqual(["pass", "bad answer", "timed out", "not run"]);
  });
  test("each figure reports values a reader can check against the rows", () => {
    const samples = ["a", "b", "c"].flatMap((id) =>
      [0, 10000, 20000, 30000].map((t_ms, idx) => ({ run_id: id, idx, t_ms, temperature_c: 55 + idx, inference_bytes: 400 * 1048576, harness_bytes: 30 * 1048576 })),
    );
    const out = new Map(figures({ ...study, definition: { ...study.definition, runtime: { threads: 4 } }, samples }, rows, "p", ["m / autonomous / 2048"], 200));
    expect([...out.keys()]).toEqual([
      "p-performance.svg",
      "p-speed.svg",
      "p-outcomes.svg",
      "p-hardware.svg",
      "p-timeline.svg",
      "p-constraints.svg",
      "p-tasks-outcome-1-1.svg",
    ]);
    // One pass of three scored attempts
    expect(out.get("p-performance.svg")).toContain(">33%<");
    expect(out.get("p-speed.svg")).toContain(">12<");
    expect(out.get("p-outcomes.svg")).toContain("1 of 3 run passed");
    expect(out.get("p-hardware.svg")).toContain("device 907 MiB");
    expect(out.get("p-timeline.svg")).toContain("Seconds into the attempt");
    expect(out.get("p-constraints.svg")).toContain("Paging against CPU use");
  });
  test("a condition with no completed model call is one marked row, not a row of zero bars", () => {
    const dead = [
      row("x", { status: "resource_limit", failure_class: "resource_limit", reason: "operation timed out", generated_tokens: null, prefill_ms: null, decode_ms: null }),
      row("y", { outcome: "excluded", observed: false, status: "infrastructure_failure", reason: "cache_reset_failed", wall_ms: null, generated_tokens: null }),
    ];
    const out = new Map(figures(study, dead, "p", ["m / autonomous / 2048"], 200));
    const svg = out.get("p-performance.svg")!;
    expect(svg).toContain("no model call completed (1 timed out, 1 not run)");
    expect(svg).not.toContain(">0%<");
  });
  test("nothing is drawn without attempts", () => {
    expect(figures(study, [], "p", [], 200)).toEqual([]);
  });
  test("the fit and the rank correlation match hand-worked values", () => {
    expect(fit([[1, 3], [2, 5], [3, 7]])).toEqual({ slope: 2, intercept: 1, r2: 1, n: 3 });
    expect(fit([[1, 1], [1, 2], [1, 3]])).toBeNull();
    expect(fit([[1, 1], [2, 2]])).toBeNull();
    // Any rising relation has rank correlation 1, straight or not
    expect(spearman([[1, 1], [2, 4], [3, 9], [4, 16], [5, 25]])).toBeCloseTo(1);
    expect(spearman([[1, 5], [2, 4], [3, 3], [4, 2], [5, 1]])).toBeCloseTo(-1);
    expect(spearman([[1, 1], [2, 2], [3, 3], [4, 4]])).toBeNull();
  });
  test("descriptive figures use the per-call rows and skip what has no data", () => {
    const turns = [0, 1, 2, 3].map((i) => ({ run_id: "a", idx: i, visible_tools: 2 + i, prompt_tokens: 100 + 50 * i, cached_tokens: 0, prefill_ms: 1000 * (i + 1), generated_tokens: 10 + i, decode_ms: 500 * (i + 1), raw_text: "x" }));
    const out = new Map(explore({ ...study, turns, calls: [{ run_id: "a", tool: "read_file", valid: 1, ok: 1 }, { run_id: "a", tool: "read_file", valid: 1, ok: 0 }] }, rows, "p", ["m / autonomous / 2048"], 200));
    expect([...out.keys()]).toEqual(["p-attempts.svg", "p-scaling.svg", "p-prompt-size.svg", "p-tools.svg"]);
    // 1 s per 50 tokens
    expect(out.get("p-scaling.svg")).toContain("m: 0.0200 s per token, R² 1.00, n=4");
    expect(out.get("p-tools.svg")).toContain("read_file");
    expect(new Map(explore({ ...study, turns: [], calls: [] }, rows, "p", ["m"], 200)).has("p-tools.svg")).toBe(false);
    expect(relations(study, rows)).toEqual([]);
  });
});
