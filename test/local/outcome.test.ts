import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { outcome } from "../../src/cli/outcome";
import { LocalD1 } from "../../src/local/d1";
import { migrate } from "../../src/local/migrate";
import type { Env } from "../../src/worker/auth";
import worker from "../../src/worker/index";

const W = { authorization: "Bearer w", "content-type": "application/json" };
const R = { authorization: "Bearer r", "content-type": "application/json" };

const run = (id: string, over: Record<string, unknown>) => ({
  id, study: "s1", job: `job-${id}`, attempt: 1, state: "complete", phase: "measured",
  model: "m", context: 2048, variant: "autonomous", variant_config: { name: "autonomous" },
  mode: "free", repeat_index: 0, case_id: id, category: "chain", split: "dev",
  trace: "/t.jsonl", status: "success", wall_ms: 10, ...over,
});

describe("one outcome rule", () => {
  it("the CLI rule gives the same outcome as v_run_summary for every kind of attempt", async () => {
    const db = new LocalD1(new Database(":memory:"));
    migrate(db);
    const env = { DB: db, WRITE_TOKEN: "w", READ_TOKEN: "r" } as unknown as Env;
    const call = async (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
      (await worker.fetch(new Request(`http://x${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)).json() as any;
    await call("PUT", "/v1/studies/s1", W, { definition: { device: "mac" } });
    const runs = [
      run("ok", {}),
      run("fail", { status: "model_failure", failure_class: "bad_answer" }),
      run("limit", { status: "resource_limit", failure_class: "resource_limit" }),
      run("infra", { status: "infrastructure_failure", failure_class: "infrastructure" }),
      run("cut", { state: "interrupted", status: "interrupted" }),
      run("wait", { status: "awaiting_judge" }),
      run("judged-pass", { status: "awaiting_judge" }),
      run("judged-fail", { status: "awaiting_judge" }),
      run("unscored", { status: "awaiting_judge" }),
    ];
    for (const r of runs) await call("POST", "/v1/runs", W, { run: r });
    for (const [id, verdict] of [["judged-pass", "pass"], ["judged-fail", "partial"], ["unscored", "unscored"]]) {
      await call("POST", "/v1/judgments", W, {
        run_id: id, cache_key: `k-${id}`, rubric: "r", config: {}, response: { verdict, provisional: true },
      });
    }
    for (const light of [1, 0]) {
      const rows = (await call("GET", `/v1/views/v_run_summary?study=s1&light=${light}`, R)).rows;
      expect(rows).toHaveLength(runs.length);
      for (const r of rows) {
        const { outcome: fromView, ...rest } = r;
        expect(outcome(rest)).toBe(fromView);
        expect(outcome(r)).toBe(fromView);
      }
      expect(Object.fromEntries(rows.map((r: any) => [r.id, r.outcome]))).toEqual({
        ok: "passed", fail: "failed", limit: "failed", infra: "excluded", cut: "excluded",
        wait: "pending", "judged-pass": "passed", "judged-fail": "failed", unscored: "pending",
      });
    }
    const [cat] = (await call("GET", "/v1/views/v_category_success?study=s1", R)).rows;
    expect(cat).toMatchObject({ attempts: 8, scored: 5, passes: 2, pending: 2, excluded: 1 });
    const [res] = (await call("GET", "/v1/views/v_resources?study=s1", R)).rows;
    expect(res).toMatchObject({ scored: 5, successes: 2 });
  });
});
