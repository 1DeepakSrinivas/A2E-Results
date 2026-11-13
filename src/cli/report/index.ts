import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { generateDiagnostics } from "../diagnostics";
import type { Client } from "../client";
import { render } from "./markdown";
import { loadReport } from "./model";
import { allPlots } from "./plots";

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
  const report = await loadReport(client, options.study, options.run);
  const dir = options.out ?? join("reports", report.study.slice(0, 12));
  const plotDir = join(dir, "plots");
  await mkdir(plotDir, { recursive: true });
  const written: string[] = [];
  for (const [name, svg] of allPlots(report)) {
    await writeFile(join(plotDir, name), svg);
    written.push(name);
  }
  const diagnostic = await generateDiagnostics(client, {
    study: report.study,
    out: join(dir, "diagnostics"),
  });
  const diagnosis = (await readFile(diagnostic.report, "utf8"))
    .replaceAll("](studies/", "](diagnostics/studies/")
    .replaceAll("](tasks/", "](diagnostics/tasks/")
    .replaceAll("](plots/", "](diagnostics/plots/");
  await writeFile(join(dir, "legacy-report.md"), render(report, written));
  await writeFile(
    join(dir, "report.md"),
    diagnosis + "\n[Legacy study tables and plots](legacy-report.md)\n",
  );
  return {
    study: report.study,
    report: join(dir, "report.md"),
    plots: written,
    attempts: report.rows.length,
  };
}
