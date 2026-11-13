import { readFile } from "node:fs/promises";
import type { Client } from "../client";
import { latestMeasured, type Study } from "./metrics";
import type { Row } from "../util";

export interface Snapshot {
  version: number;
  started: string;
  finished: string;
  studies: Study[];
  examples?: Row[];
}
export async function mapLimit<T, U>(
  items: T[],
  fn: (item: T) => Promise<U>,
): Promise<U[]> {
  const out: U[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}
export async function readSnapshot(path: string): Promise<Snapshot> {
  const x = JSON.parse(await readFile(path, "utf8"));
  if (![1, 2].includes(x.version) || !Array.isArray(x.studies))
    throw new Error(
      "Unsupported diagnostic snapshot; expected research v1 or diagnostic v2",
    );
  for (const s of x.studies) {
    if (
      typeof s.id !== "string" ||
      !Array.isArray(s.rows) ||
      !s.definition ||
      typeof s.definition !== "object"
    )
      throw new Error("Invalid study in snapshot");
    for (const key of ["samples", "calls", "turns", "checks", "cases", "loads"])
      if (s[key] !== undefined && !Array.isArray(s[key]))
        throw new Error(`Invalid ${key} in snapshot`);
  }
  return x;
}
export async function enrich<T extends Study>(
  client: Client,
  studies: T[],
): Promise<T[]> {
  return mapLimit(studies, async (s) => {
    const rows = latestMeasured(s.rows);
    const details = await mapLimit(rows, async (r) => {
      const [samples, calls, turns, checks] = await Promise.all([
        r.sample_count === 0
          ? Promise.resolve([])
          : client.all("/v1/samples", { run_id: r.id }),
        client.all("/v1/tool_calls", { run_id: r.id }),
        client.all("/v1/turns", { run_id: r.id }),
        client.all("/v1/checks", { run_id: r.id }),
      ]);
      return { samples, calls, turns, checks };
    });
    return {
      ...s,
      samples: details.flatMap((d) => d.samples),
      calls: details.flatMap((d) => d.calls),
      turns: details.flatMap((d) => d.turns),
      checks: details.flatMap((d) => d.checks),
    };
  });
}
export async function load(
  client: Client,
  prefixes?: string[],
): Promise<Snapshot> {
  const started = new Date().toISOString();
  const list = await client.all("/v1/studies");
  const selected = prefixes?.length
    ? prefixes.map((id) => {
        const matches = list.filter((s) => s.id.startsWith(id));
        if (matches.length !== 1)
          throw new Error(
            `Study prefix must identify exactly one study: ${id}`,
          );
        return matches[0];
      })
    : [...list]
        .sort((a, b) =>
          String(b.created_at).localeCompare(String(a.created_at)),
        )
        .slice(0, 1);
  if (!selected.length) throw new Error("No studies found");
  const data = await mapLimit(
    [...new Map(selected.map((s) => [s.id, s])).values()],
    async (s) => {
      const [rows, cases, loads] = await Promise.all([
        client.all("/v1/views/v_run_summary", { study: s.id, light: 1 }),
        client.all("/v1/cases", { study: s.id }),
        client.all("/v1/model_loads", { study: s.id }),
      ]);
      return {
        id: s.id as string,
        definition: JSON.parse(s.definition),
        created: s.created_at,
        rows,
        cases,
        loads,
      };
    },
  );
  const studies = await enrich(client, data);
  return { version: 2, started, finished: new Date().toISOString(), studies };
}
