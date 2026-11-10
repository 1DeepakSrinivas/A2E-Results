import { groupAttempts, type Report } from "../../src/cli/report/model";
import { render } from "../../src/cli/report/markdown";
import type { Row } from "../../src/cli/util";

export function renderReport(rows: Row[]): string {
  const definition = { suite: { models: ["m"], variants: [{ name: "autonomous" }] } };
  const { groups, models } = groupAttempts(rows, definition);
  const report: Report = {
    study: "s".repeat(12), createdAt: "now", definition, rows, groups, models, loads: [],
    judgeCalls: null, calibrationCalls: null, calibration: null, failed: [], timeline: null, memoryLimitMb: null,
  };
  return render(report, []);
}
