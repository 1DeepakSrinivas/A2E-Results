#!/usr/bin/env bun
import "./env";
import { parseArgs } from "node:util";
import { Client } from "./client";
import { generateDiagnostics } from "./diagnostics";
import { generateResearch } from "./research";
import { syncCommand } from "./sync";
import {
  exportCommand,
  importCommand,
  judgeCommand,
  probeCommand,
  reportCommand,
  resultsCommand,
  runsCommand,
} from "./commands";

const USAGE = `a2e-results [command] [options]

  (no command)                         open the interactive menu
  runs [--device D] [--suite S] [--split S] [--model M] [--json]   list the runs
  results [--study ID] [--device D] [--json]   grouped success summary
  export --out DIR [--study ID] [--device D]   CSV of every attempt (one row per attempt)
  judge [--study ID] [--device D] [--calibration FILE] [--config judge.toml]
  diagnose [--studies ID,ID | --snapshot FILE] [--model M] [--variant V] [--category C] [--task T] [--baseline V] [--out DIR]   edge bottleneck report
  research-report [--studies ID,ID,... | --snapshot FILE] [--out DIR]   combined research report
  report [--study ID] [--device D] [--out DIR] [--run ID]
  judge-probe [--config judge.toml]    try each structured-output strategy once against the configured model
  sync pull|push [--cloud-url URL]     copy results between the cloud Worker and the server at WORKER_URL
  import --db PATH                     one-time import of a local native.sqlite3 (needs WRITE_TOKEN)

--device is rpi (or pi3bplus) or mac. Without --study it picks the newest run on that device.
Environment: WORKER_URL, READ_TOKEN, WRITE_TOKEN (import, sync), CLOUD_URL, CLOUD_READ_TOKEN, CLOUD_WRITE_TOKEN (sync), OPENROUTER_API_KEY (judge)
`;

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      study: { type: "string" },
      studies: { type: "string" },
      snapshot: { type: "string" },
      variant: { type: "string" },
      category: { type: "string" },
      task: { type: "string" },
      baseline: { type: "string" },
      device: { type: "string" },
      suite: { type: "string" },
      split: { type: "string" },
      model: { type: "string" },
      json: { type: "boolean" },
      out: { type: "string" },
      run: { type: "string" },
      db: { type: "string" },
      "cloud-url": { type: "string" },
      config: { type: "string", default: "judge.toml" },
      calibration: { type: "string" },
    },
  });
  const config = values.config!;
  switch (command) {
    case undefined: {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        console.log(USAGE);
        return;
      }
      const { runMenu } = await import("./interactive");
      await runMenu(Client.fromEnv(), config);
      return;
    }
    case "runs":
      return runsCommand(Client.fromEnv(), values);
    case "results":
      return resultsCommand(Client.fromEnv(), values);
    case "export":
      return exportCommand(Client.fromEnv(), values);
    case "judge":
      return judgeCommand(Client.fromEnv(), { ...values, config });
    case "diagnose":
      console.log(
        JSON.stringify(
          await generateDiagnostics(
            values.snapshot ? undefined : Client.fromEnv(),
            values,
          ),
          null,
          2,
        ),
      );
      return;
    case "research-report":
      console.log(
        JSON.stringify(
          await generateResearch(
            values.snapshot ? undefined : Client.fromEnv(),
            values,
          ),
          null,
          2,
        ),
      );
      return;
    case "report":
      return reportCommand(Client.fromEnv(), values);
    case "judge-probe":
      return probeCommand(config);
    case "sync":
      return syncCommand(rest[0], values["cloud-url"]);
    case "import":
      return importCommand(Client.fromEnv("write"), values.db);
    default:
      console.log(USAGE);
      if (command !== "help") process.exit(1);
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
