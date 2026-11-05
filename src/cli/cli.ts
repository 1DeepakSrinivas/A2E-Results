#!/usr/bin/env bun
import "./env";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "./client";
import { loadJudgeConfig, requireEnv } from "./config";
import { importLocal } from "./importer";
import * as judge from "./judge";
import { OpenRouterTransport } from "./llm";
import { generate } from "./report";
import { Rubric } from "./rubric";
import { summary, toCsv } from "./summary";

const USAGE = `a2e-results <command> [options]

  results [--study ID] [--json]        grouped success summary
  export --out DIR [--study ID]        CSV of every attempt (one row per attempt)
  judge [--study ID] [--calibration FILE] [--config judge.toml]
  report [--study ID] [--out DIR] [--run ID]
  judge-probe [--config judge.toml]    try each structured-output strategy once against the configured model
  import --db PATH                     one-time import of a local native.sqlite3 (needs WRITE_TOKEN)

Environment: WORKER_URL, READ_TOKEN, WRITE_TOKEN (import), OPENROUTER_API_KEY (judge)
`;

async function summaryRows(client: Client, study?: string) {
  return client.all("/v1/views/v_run_summary", { light: 1, study });
}

async function resolveStudy(client: Client, prefix?: string): Promise<string | undefined> {
  if (!prefix) return undefined;
  const match = (await client.all("/v1/studies")).find((s) => s.id.startsWith(prefix));
  if (!match) throw new Error(`no study matches ${prefix}`);
  return match.id;
}

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      study: { type: "string" },
      json: { type: "boolean" },
      out: { type: "string" },
      run: { type: "string" },
      db: { type: "string" },
      config: { type: "string", default: "judge.toml" },
      calibration: { type: "string" },
    },
  });
  switch (command) {
    case "results": {
      const client = Client.fromEnv();
      const result = summary(await summaryRows(client, await resolveStudy(client, values.study)));
      if (values.json) console.log(JSON.stringify(result, null, 2));
      else {
        for (const g of result.groups) {
          const rate = g.success_rate === null ? "n/a" : `${(g.success_rate * 100).toFixed(1)}%`;
          console.log(`${JSON.stringify(g.group)} attempts=${g.attempts} scored=${g.scored} success=${rate} unscored=${g.unscored}`);
        }
      }
      return;
    }
    case "export": {
      if (!values.out) throw new Error("--out DIR is required");
      const client = Client.fromEnv();
      const rows = await summaryRows(client, await resolveStudy(client, values.study));
      await mkdir(values.out, { recursive: true });
      const file = join(values.out, "attempts.csv");
      await writeFile(file, toCsv(rows));
      console.log(JSON.stringify({ file, attempts: rows.length }));
      return;
    }
    case "judge": {
      const client = Client.fromEnv();
      const config = await loadJudgeConfig(values.config!);
      const rubrics = await Rubric.loadDir(config.rubrics_dir);
      const transport = new OpenRouterTransport(config, requireEnv("OPENROUTER_API_KEY"));
      const study = await resolveStudy(client, values.study);
      const result = await judge.run(client, transport, config, rubrics, { study, calibration: values.calibration });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "report": {
      const result = await generate(Client.fromEnv(), values);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "judge-probe": {
      const config = await loadJudgeConfig(values.config!);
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
      return;
    }
    case "import": {
      if (!values.db) throw new Error("--db PATH is required");
      console.log(JSON.stringify(await importLocal(Client.fromEnv("write"), values.db), null, 2));
      return;
    }
    default:
      console.log(USAGE);
      if (command && command !== "help") process.exit(1);
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
