import { describe, expect, test } from "bun:test";
import { ending, endingLabel, figures } from "../../src/cli/diagnostics/figures";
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
  test("each figure reports counts a reader can check against the rows", () => {
    const out = new Map(figures(study, rows, "p", ["m / autonomous / 2048"], 200));
    expect([...out.keys()]).toEqual([
      "p-outcomes.svg",
      "p-progress.svg",
      "p-checks.svg",
      "p-bottlenecks.svg",
      "p-memory-fit.svg",
      "p-tasks-outcome-1-1.svg",
    ]);
    expect(out.get("p-outcomes.svg")).toContain("1 of 3 run passed");
    // Replied 2 of 3 run, called a tool 1 of 3, answered 2 of 3, passed 1 of 3
    const progress = out.get("p-progress.svg")!;
    expect(progress.match(/>2\/3</g)?.length).toBe(2);
    expect(progress.match(/>1\/3</g)?.length).toBe(4);
    expect(out.get("p-checks.svg")).toContain(">1/2<");
    // The timed-out attempt has no server timing and the excluded one did not run
    expect(out.get("p-bottlenecks.svg")).toContain("2/4 attempts");
    expect(out.get("p-memory-fit.svg")).toContain("device memory 907 MiB");
  });
  test("nothing is drawn without attempts", () => {
    expect(figures(study, [], "p", [], 200)).toEqual([]);
  });
});
