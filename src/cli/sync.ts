import { Client } from "./client";
import type { Row } from "./util";

const OMIT = {
  case: ["study"],
  load: [],
  run: ["power_modeled"],
  child: ["run_id"],
  sample: ["run_id", "load_id"],
};

function pick(row: Row, omit: string[]): Row {
  return Object.fromEntries(Object.entries(row).filter(([k, v]) => !omit.includes(k) && v !== null));
}

export interface SyncResult {
  studies: number;
  loads: number;
  runs: number;
}

// Copies studies, model loads and attempts from one server to another through their APIs; writes are idempotent
export async function copyResults(source: Client, target: Client): Promise<SyncResult> {
  const result: SyncResult = { studies: 0, loads: 0, runs: 0 };

  for (const { id } of await source.all("/v1/studies")) {
    const { study, cases } = await source.get(`/v1/studies/${id}`);
    await target.put(`/v1/studies/${id}`, {
      definition: study.definition,
      cases: cases.map((c: Row) => pick(c, OMIT.case)),
    });
    if (study.judge_config) {
      await target.put(`/v1/studies/${id}/judge_config`, { config: study.judge_config }).catch(() => {});
    }
    result.studies++;
  }

  for (const load of await source.all("/v1/model_loads")) {
    const samples = (await source.all("/v1/samples", { load_id: load.id })).map((s) => pick(s, OMIT.sample));
    await target.post("/v1/loads", { ...pick(load, OMIT.load), samples });
    result.loads++;
  }

  for (const run of await source.all("/v1/runs")) {
    const children = async (table: string) =>
      (await source.all(`/v1/${table}`, { run_id: run.id })).map((r) => pick(r, table === "samples" ? OMIT.sample : OMIT.child));
    await target.post("/v1/runs", {
      run: pick(run, OMIT.run),
      turns: await children("turns"),
      tool_calls: await children("tool_calls"),
      checks: await children("checks"),
      samples: await children("samples"),
    });
    result.runs++;
  }
  return result;
}

function remote(env: NodeJS.ProcessEnv, url: string | undefined) {
  const base = url ?? env.CLOUD_URL;
  if (!base) throw new Error("--cloud-url or CLOUD_URL is missing");
  if (!env.CLOUD_READ_TOKEN || !env.CLOUD_WRITE_TOKEN) throw new Error("CLOUD_READ_TOKEN and CLOUD_WRITE_TOKEN are required");
  return { read: new Client(base, env.CLOUD_READ_TOKEN), write: new Client(base, env.CLOUD_WRITE_TOKEN, env.CLOUD_WRITE_TOKEN) };
}

// pull: cloud to the server at WORKER_URL; push: the server at WORKER_URL to cloud
export async function syncCommand(direction: string | undefined, cloudUrl?: string) {
  if (direction !== "pull" && direction !== "push") throw new Error("usage: sync pull|push [--cloud-url URL]");
  const cloud = remote(process.env, cloudUrl);
  const local = { read: Client.fromEnv("read"), write: Client.fromEnv("write") };
  const [from, to] = direction === "pull" ? [cloud, local] : [local, cloud];
  console.log(JSON.stringify(await copyResults(from.read, to.write), null, 2));
}
