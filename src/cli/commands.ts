import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "./client";
import { loadJudgeConfig, requireEnv } from "./config";
import { studyTable } from "./format";
import { importLocal } from "./importer";
import * as judge from "./judge";
import { OpenRouterTransport } from "./llm";
import { generate } from "./report";
import { Rubric } from "./rubric";
import { deviceLabel, filterStudies, listStudies, normalizeDevice, type StudyFilter } from "./studies";
import { summary, toCsv } from "./summary";
import type { Row } from "./util";

export interface StudyOptions {
  study?: string;
  device?: string;
}

// The id of the study named by a prefix, or the newest one on a device; undefined when neither is given
export async function resolveStudy(client: Client, { study, device }: StudyOptions): Promise<string | undefined> {
  if (!study && !device) return undefined;
  const list = filterStudies(await listStudies(client), { device });
  const match = study ? list.find((s) => s.id.startsWith(study)) : list[0];
  if (match) return match.id;
  const where = device ? ` on ${deviceLabel(normalizeDevice(device) ?? device)}` : "";
  throw new Error(study ? `no study matches ${study}${where}` : `no study${where}`);
}

export const summaryRows = (client: Client, study?: string): Promise<Row[]> =>
  client.all("/v1/views/v_run_summary", { light: 1, study });

export function resultsText(result: ReturnType<typeof summary>): string {
  return result.groups
    .map((g) => {
      const rate = g.success_rate === null ? "n/a" : `${(g.success_rate * 100).toFixed(1)}%`;
      return `${JSON.stringify(g.group)} attempts=${g.attempts} scored=${g.scored} success=${rate} unscored=${g.unscored}`;
    })
    .join("\n");
}

export async function resultsCommand(client: Client, options: StudyOptions & { json?: boolean }) {
  const result = summary(await summaryRows(client, await resolveStudy(client, options)));
  console.log(options.json ? JSON.stringify(result, null, 2) : resultsText(result));
}

// Writes attempts.csv for one study, or for every study when none is given
export async function exportCsv(client: Client, study: string | undefined, out: string) {
  const rows = await summaryRows(client, study);
  await mkdir(out, { recursive: true });
  const file = join(out, "attempts.csv");
  await writeFile(file, toCsv(rows));
  return { file, attempts: rows.length };
}

export async function exportCommand(client: Client, options: StudyOptions & { out?: string }) {
  if (!options.out) throw new Error("--out DIR is required");
  console.log(JSON.stringify(await exportCsv(client, await resolveStudy(client, options), options.out)));
}

export async function runJudge(
  client: Client,
  options: { study?: string; calibration?: string; config: string },
) {
  const config = await loadJudgeConfig(options.config);
  const rubrics = await Rubric.loadDir(config.rubrics_dir);
  const transport = new OpenRouterTransport(config, requireEnv("OPENROUTER_API_KEY"));
  return judge.run(client, transport, config, rubrics, { study: options.study, calibration: options.calibration });
}

export async function judgeCommand(
  client: Client,
  options: StudyOptions & { calibration?: string; config: string },
) {
  const study = await resolveStudy(client, options);
  console.log(JSON.stringify(await runJudge(client, { ...options, study }), null, 2));
}

export async function reportCommand(client: Client, options: StudyOptions & { out?: string; run?: string }) {
  const study = await resolveStudy(client, options);
  console.log(JSON.stringify(await generate(client, { study, out: options.out, run: options.run }), null, 2));
}

export async function probeCommand(configPath: string) {
  const config = await loadJudgeConfig(configPath);
  if (!config.model || !config.provider) throw new Error("configure judge.model and judge.provider explicitly");
  const rubric = (await Rubric.loadDir(config.rubrics_dir)).get("retrieval_summary");
  if (!rubric) throw new Error("retrieval_summary rubric not found");
  const probePacket = {
    prompt: "How much RAM does the device have?",
    required_facts: ["1 GB RAM"],
    evidence: [{ source_id: "s1", text: "The device has 1 GB of RAM.", url: "https://example.org" }],
    answer: "The device has 1 GB of RAM [s1].",
  };
  for (const structured of ["output_config", "tool", "text"] as const) {
    const transport = new OpenRouterTransport({ ...config, structured }, requireEnv("OPENROUTER_API_KEY"));
    try {
      const completion = await transport.complete(rubric, probePacket);
      const { content, ...meta } = completion;
      const verdict = rubric.assess(JSON.parse(content), probePacket).verdict;
      console.log(JSON.stringify({ structured, ok: true, verdict, ...meta }));
    } catch (error) {
      console.log(JSON.stringify({ structured, ok: false, error: error instanceof Error ? error.message : String(error) }));
    }
  }
}

export async function importCommand(client: Client, db?: string) {
  if (!db) throw new Error("--db PATH is required");
  console.log(JSON.stringify(await importLocal(client, db), null, 2));
}

export async function runsCommand(client: Client, options: StudyFilter & { json?: boolean }) {
  const list = filterStudies(await listStudies(client), options);
  console.log(options.json ? JSON.stringify(list, null, 2) : list.length ? studyTable(list) : "no runs match");
}
