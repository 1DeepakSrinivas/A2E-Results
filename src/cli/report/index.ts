import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { renderDiagnostics } from "../diagnostics";
import { load } from "../diagnostics/data";
import type { Client } from "../client";
import { loadReport } from "./model";
import { resourceTimeline } from "./plots";

export interface ReportResult {
  study: string;
  report: string;
  plots: string[];
  attempts: number;
}

// Writes report.md and plots/*.svg for the newest study, or the one matching the prefix
export async function generate(
  client: Client,
  options: { study?: string; out?: string; run?: string },
): Promise<ReportResult> {
  const snapshot = await load(
    client,
    options.study ? [options.study] : undefined,
  );
  const study = snapshot.studies[0];
  const dir = options.out ?? join("reports", study.id.slice(0, 12));
  const legacy = options.run
    ? await loadReport(client, study.id, options.run)
    : null;
  const result = await renderDiagnostics(snapshot, { out: dir });
  if (legacy) {
    const timeline = resourceTimeline(legacy);
    if (timeline) {
      const name = "resource_timeline.svg";
      await writeFile(join(dir, "plots", name), timeline);
      await appendFile(
        result.report,
        "\n[Requested resource timeline](plots/resource_timeline.svg)\n",
      );
      result.plots.push(name);
    }
  }
  return {
    study: study.id,
    report: result.report,
    plots: result.plots,
    attempts: result.attempts,
  };
}
