import { expect, test } from "bun:test";
import { conditionKey, conditionStats, type DeviceSide } from "../../src/cli/compare";
import { compareTables, resultsTable, studyRows, textTable } from "../../src/cli/format";
import { summary } from "../../src/cli/summary";
import { buildStudies } from "../../src/cli/studies";

const MB = 1_048_576;
const attempt = (model: string, caseId: string, passed: number, wall: number) => ({
  model, variant: "autonomous", context: 1024, case_id: caseId, passed, pending: 0,
  wall_ms: wall, combined_peak_bytes: 300 * MB, generated_tokens: 100, decode_ms: 1000,
});

test("textTable pads columns to the widest cell", () => {
  expect(textTable(["A", "Long"], [["xx", "y"]])).toBe("A   Long\n--  ----\nxx  y");
});

test("study rows line up and show n/a for a study without scored attempts", () => {
  const list = buildStudies(
    [{ id: "abcdefghij", created_at: "2026-11-05 10:00:00", definition: JSON.stringify({ device: "mac", suite: { name: "core", split: "dev", models: ["m"] } }) }],
    [],
  );
  expect(studyRows(list)).toEqual(["2026-11-05  abcdefgh  Mac  core/dev  1 models  0 attempts  0 pending  n/a"]);
});

test("condition stats give success, wall time, memory and decode speed", () => {
  const rows = [attempt("m1", "c1", 1, 1000), attempt("m1", "c2", 0, 3000)];
  const stats = conditionStats(rows, {}).get(conditionKey("m1", "autonomous", 1024))!;
  expect(stats.successRate).toBe(0.5);
  expect(stats.medianMs).toBe(1000);
  expect(stats.p95Ms).toBe(3000);
  expect(stats.peakMb).toBe(300);
  expect(stats.tokensPerSecond).toBe(100);
});

test("the comparison has a column per device and n/a where a device lacks a condition", () => {
  const mac: DeviceSide = { device: "mac", study: "a", stats: conditionStats([attempt("m1", "c1", 1, 1000), attempt("m2", "c1", 1, 500)], {}) };
  const pi: DeviceSide = { device: "pi3bplus", study: "b", stats: conditionStats([attempt("m1", "c1", 0, 8000)], {}) };
  const text = compareTables([mac, pi]);
  expect(text).toContain("Condition");
  expect(text).toContain("Mac");
  expect(text).toContain("Raspberry Pi 3B+");
  const success = text.split("\n\n")[0];
  expect(success).toContain("m1 · autonomous @1024  100.0%  0.0%");
  expect(success).toContain("m2 · autonomous @1024  100.0%  n/a");
});

test("the results table has one row per group and leaves out the study id", () => {
  const rows = [{ ...attempt("m1", "c1", 1, 1000), study: "s", category: "web", phase: "measured", state: "complete" }];
  const text = resultsTable(summary(rows));
  expect(text.split("\n")).toHaveLength(3);
  expect(text).toContain("web       m1     autonomous  1024     1         1       100.0%   n/a        0");
});

test("the results table shows the milestone score and n/a when it is missing", () => {
  const base = { study: "s", category: "web", phase: "measured", state: "complete" };
  const scored = resultsTable(summary([{ ...attempt("m1", "c1", 0, 1000), ...base, milestone_score: 0.25 }]));
  expect(scored).toContain("Milestone");
  expect(scored).toContain("25.0%");
  expect(resultsTable(summary([{ ...attempt("m1", "c1", 1, 1000), ...base }]))).toContain("n/a");
});
