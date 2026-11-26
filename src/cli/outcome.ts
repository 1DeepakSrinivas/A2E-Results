// One outcome rule for every report.
// v_run_summary computes the same outcome in SQL; rows that carry it use it as is.
import { isExcluded, isOne, type Row } from "./util";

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
