import type { ConditionStats, DeviceSide } from "./compare";
import type { summary } from "./summary";
import type { StudyInfo } from "./studies";
import { deviceLabel } from "./studies";

const NA = "n/a";

// Pads every column to its widest cell
export function textTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  return [line(headers), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

const percent = (v: number | null) => (v === null ? NA : `${(v * 100).toFixed(1)}%`);

// One aligned line per study, as shown in the run picker
export function studyRows(list: StudyInfo[]): string[] {
  const cells = list.map((s) => [
    s.createdAt.slice(0, 10),
    s.id.slice(0, 8),
    s.deviceLabel,
    s.suite && s.split ? `${s.suite}/${s.split}` : s.suite || NA,
    `${s.models.length} models`,
    `${s.attempts} attempts`,
    `${s.pending} pending`,
    percent(s.successRate),
  ]);
  const widths = (cells[0] ?? []).map((_, i) => Math.max(...cells.map((c) => c[i].length)));
  return cells.map((c) => c.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd());
}

export const studyTable = (list: StudyInfo[]) =>
  textTable(
    ["Date", "Id", "Device", "Suite", "Models", "Attempts", "Pending", "Success"],
    list.map((s) => [
      s.createdAt.slice(0, 10),
      s.id.slice(0, 12),
      s.deviceLabel,
      s.suite && s.split ? `${s.suite}/${s.split}` : s.suite || NA,
      String(s.models.length),
      String(s.attempts),
      String(s.pending),
      percent(s.successRate),
    ]),
  );

const METRICS: [string, (s: ConditionStats) => string][] = [
  ["Success", (s) => percent(s.successRate)],
  ["Median wall s", (s) => (s.medianMs === null ? NA : (s.medianMs / 1000).toFixed(2))],
  ["p95 wall s", (s) => (s.p95Ms === null ? NA : (s.p95Ms / 1000).toFixed(2))],
  ["Peak memory MB", (s) => (s.peakMb === null ? NA : s.peakMb.toFixed(0))],
  ["Tokens per s", (s) => (s.tokensPerSecond === null ? NA : s.tokensPerSecond.toFixed(1))],
];

// One table per metric with a column per device; n/a where a device has no such condition
export function compareTables(sides: DeviceSide[]): string {
  const conditions = [...new Set(sides.flatMap((s) => [...s.stats.keys()]))].sort();
  return METRICS.map(([name, format]) => {
    const rows = conditions.map((c) => [
      c,
      ...sides.map((side) => {
        const stats = side.stats.get(c);
        return stats ? format(stats) : NA;
      }),
    ]);
    return `${name}\n${textTable(["Condition", ...sides.map((s) => deviceLabel(s.device))], rows)}`;
  }).join("\n\n");
}

// Results of one study as a table: one row per category, model, variant and context
export function resultsTable(result: ReturnType<typeof summary>): string {
  return textTable(
    ["Category", "Model", "Variant", "Context", "Attempts", "Scored", "Success", "Milestone", "Unscored", "Excluded"],
    result.groups.map((g) => [
      String(g.group.category ?? ""),
      String(g.group.model ?? ""),
      String(g.group.variant ?? ""),
      String(g.group.context ?? ""),
      String(g.attempts),
      String(g.scored),
      percent(g.success_rate),
      percent(g.milestone_score),
      String(g.unscored),
      String(g.excluded),
    ]),
  );
}
