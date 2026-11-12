import { expect, test } from "bun:test";
import { renderReport } from "./report-fixture";
import { compare, summary } from "../../src/cli/summary";
import { failureTotals } from "../../src/cli/report/plots";

const row = (over: Record<string, unknown>) => ({
  study: "s", phase: "measured", state: "complete", category: "web", model: "m", variant: "autonomous",
  context: 1024, case_id: "c1", passed: 1, pending: 0, status: "success", failure_class: null, ...over,
});

test("infrastructure and interrupted attempts leave the denominator", () => {
  const rows = [
    row({}),
    row({ case_id: "c2", passed: 0, status: "failed", failure_class: "wrong_args" }),
    row({ case_id: "c3", passed: 0, status: "infrastructure_failure", failure_class: "llama_commit_mismatch" }),
    row({ case_id: "c4", passed: 0, status: "interrupted" }),
  ];
  const g = summary(rows).groups[0];
  expect(g).toMatchObject({ attempts: 4, scored: 2, excluded: 2, successes: 1, success_rate: 0.5 });
});

test("a group of only excluded attempts has no rate", () => {
  const rows = [row({ passed: 0, status: "infrastructure_failure" })];
  expect(summary(rows).groups[0]).toMatchObject({ scored: 0, excluded: 1, success_rate: null });
});

test("macro success averages categories, pooled counts attempts", () => {
  const rows = [
    row({ case_id: "a", category: "web" }),
    row({ case_id: "b", category: "web" }),
    row({ case_id: "c", category: "web" }),
    row({ case_id: "d", category: "file", passed: 0, status: "failed" }),
  ];
  expect(summary(rows).overall[0]).toMatchObject({ categories: 2, macro_success: 0.5, pooled_success: 0.75 });
});

test("variants are compared on shared tasks with flips listed", () => {
  const rows = [
    row({ case_id: "a" }), row({ case_id: "b" }), row({ case_id: "c", passed: 0 }),
    row({ variant: "guided", case_id: "a", passed: 0 }), row({ variant: "guided", case_id: "b" }),
    row({ variant: "guided", case_id: "c" }), row({ variant: "guided", case_id: "z" }),
  ];
  const [c] = compare(rows);
  expect(c).toMatchObject({ baseline: "autonomous", variant: "guided", tasks: 3, lost: ["a"], gained: ["c"] });
  expect(c.difference).toBe(0);
});

test("a report of only infrastructure failures says no valid attempts", () => {
  const rows = Array.from({ length: 5 }, (_, i) =>
    row({ id: `r${i}`, case_id: `c${i}`, passed: 0, status: "infrastructure_failure", failure_class: "infrastructure_failure", reason: "llama_commit_mismatch" }));
  const md = renderReport(rows);
  expect(md).toContain("no valid attempts");
  expect(md).toContain("Excluded attempts");
  expect(md).not.toContain("0.0%");
  expect(md).toContain("No scored attempt failed.");
});

test("the runner failure classes no_tool_use and tool_error_abandoned count as scored failures", () => {
  const rows = [
    row({ passed: 0, status: "failed", failure_class: "no_tool_use" }),
    row({ case_id: "c2", passed: 0, status: "failed", failure_class: "tool_error_abandoned" }),
  ];
  expect([...failureTotals(rows)]).toEqual([["no_tool_use", 1], ["tool_error_abandoned", 1]]);
});

test("milestone score, abstention and attempted calls are averaged over scored attempts only", () => {
  const rows = [
    row({ milestone_score: 1, attempted_calls: 2, expected_calls: 2, abstained: null }),
    row({ case_id: "c2", passed: 0, status: "failed", failure_class: "wrong_args", milestone_score: 0.5, attempted_calls: 3, expected_calls: 2 }),
    row({ case_id: "c3", category: "irrelevance", passed: 1, milestone_score: 1, attempted_calls: 0, expected_calls: 0, abstained: 1 }),
    row({ case_id: "c4", category: "irrelevance", passed: 0, status: "failed", milestone_score: 0, attempted_calls: 1, expected_calls: 0, abstained: 0 }),
    row({ case_id: "c5", passed: 0, status: "infrastructure_failure", milestone_score: 0, attempted_calls: 9, expected_calls: 1 }),
    row({ case_id: "c6", passed: 0, pending: 1, milestone_score: 0, attempted_calls: 9, expected_calls: 1 }),
  ];
  const [o] = summary(rows).overall;
  expect(o.milestone_score).toBeCloseTo(2.5 / 4);
  expect(o.abstention_rate).toBe(0.5);
  expect(o.attempted_per_expected).toBe(6 / 4);
  expect(renderReport(rows)).toContain("Milestone score");
});

test("reports without scoring fields show no partial credit table", () => {
  expect(renderReport([row({})])).not.toContain("Milestone score");
  expect(summary([row({})]).overall[0].milestone_score).toBeNull();
});

test("a group carries its milestone mean, abstention counts and call totals", () => {
  const rows = [
    row({ milestone_score: 1, attempted_calls: 1, expected_calls: 1 }),
    row({ case_id: "c2", passed: 0, status: "failed", milestone_score: 0, attempted_calls: 2, expected_calls: 1, abstained: true }),
    row({ case_id: "c3", milestone_score: null, attempted_calls: null, expected_calls: null, abstained: 0 }),
  ];
  const [g] = summary(rows).groups;
  expect(g).toMatchObject({
    milestone_n: 2, milestone_sum: 1, milestone_score: 0.5,
    abstained: 1, abstain_n: 2, attempted_calls: 3, expected_calls: 2,
  });
});

test("a group with no scored attempt has no milestone score", () => {
  const [g] = summary([row({ passed: 0, status: "infrastructure_failure", milestone_score: 1 })]).groups;
  expect(g).toMatchObject({ milestone_n: 0, milestone_score: null, abstain_n: 0 });
  const [o] = summary([row({ pending: 1, milestone_score: 1 })]).overall;
  expect(o).toMatchObject({ milestone_score: null, abstention_rate: null, attempted_per_expected: null });
});

test("the overall milestone score pools attempts across categories, not category means", () => {
  const rows = [
    row({ category: "web", milestone_score: 1 }),
    row({ category: "web", case_id: "c2", milestone_score: 1 }),
    row({ category: "web", case_id: "c3", milestone_score: 1 }),
    row({ category: "files", case_id: "c4", milestone_score: 0 }),
  ];
  const [o] = summary(rows).overall;
  expect(o.milestone_score).toBe(0.75);
});

test("expected calls of zero give no calls per expected call", () => {
  const [o] = summary([row({ attempted_calls: 2, expected_calls: 0 })]).overall;
  expect(o.attempted_per_expected).toBeNull();
});

test("the partial credit table shows milestone, abstention and call ratio", () => {
  const md = renderReport([
    row({ milestone_score: 0.5, attempted_calls: 3, expected_calls: 2 }),
    row({ case_id: "c2", category: "irrelevance", milestone_score: 1, attempted_calls: 0, expected_calls: 0, abstained: 1 }),
  ]);
  expect(md).toContain("Calls per expected call");
  expect(md).toContain("75.0%");
  expect(md).toContain("100.0%");
  expect(md).toContain("1.50");
});

test("the energy table shows joules and CPU seconds per success", () => {
  const md = renderReport([
    row({ energy_j: 10, cpu_time_ms: 2000, power_scope: "modeled: Joular" }),
    row({ case_id: "c2", energy_j: 20, cpu_time_ms: 4000, power_scope: "modeled: Joular" }),
  ]);
  expect(md).toContain("Joules per success");
  expect(md).toContain("CPU s per success");
  expect(md).toContain("| m · autonomous | n/a | n/a | 15.0 | 15.0 | 3.00 | 2/2 | 2/2 | modeled: Joular |");
});

test("the energy table shows n/a per success when nothing passed", () => {
  const md = renderReport([
    row({ passed: 0, status: "failed", energy_j: 10, cpu_time_ms: 2000 }),
    row({ case_id: "c2", passed: 0, status: "failed" }),
  ]);
  expect(md).toContain("| m · autonomous | n/a | n/a | 10.0 | n/a | n/a | 1/2 | 1/2 | n/a |");
});

test("the energy table shows n/a per success for incomplete readings in the same scope", () => {
  const md = renderReport([
    row({ energy_j: 20, cpu_time_ms: 4000, power_scope: "system" }),
    row({ case_id: "c2", power_scope: "system" }),
    row({ variant: "energy-only", energy_j: 0, power_scope: "system" }),
  ]);
  expect(md).toContain("| m · autonomous | n/a | n/a | 20.0 | n/a | n/a | 1/2 | 1/2 | system |");
  expect(md).toContain("| m · energy-only | n/a | n/a | 0.0 | 0.0 | n/a | 1/1 | 0/1 | system |");
});

test("an unavailable attempt does not hide a later modeled reading", () => {
  const md = renderReport([
    row({ power_scope: "unavailable" }),
    row({ case_id: "c2", power_scope: "modeled: Joular", energy_j: 20, cpu_time_ms: 4000 }),
  ]);
  expect(md).toContain("| m · autonomous | n/a | n/a | n/a | n/a | n/a | 0/1 | 0/1 | unavailable |");
  expect(md).toContain("| m · autonomous | n/a | n/a | 20.0 | 20.0 | 4.00 | 1/1 | 1/1 | modeled: Joular |");
});

test("the energy table reports modeled and measured power scopes separately", () => {
  const md = renderReport([
    row({ power_scope: "modeled: Joular", energy_j: 20, cpu_time_ms: 4000 }),
    row({ case_id: "c2", power_scope: "meter", energy_j: 100, cpu_time_ms: 2000 }),
    row({ case_id: "c3", power_scope: "meter", energy_j: 40, cpu_time_ms: 1000, passed: 0, status: "failed" }),
  ]);
  expect(md).toContain("| m · autonomous | n/a | n/a | 20.0 | 20.0 | 4.00 | 1/1 | 1/1 | modeled: Joular |");
  expect(md).toContain("| m · autonomous | n/a | n/a | 70.0 | 140.0 | 3.00 | 2/2 | 2/2 | meter |");
});
