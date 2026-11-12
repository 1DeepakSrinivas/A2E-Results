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
