import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import type { Env } from "../../src/worker/auth";
import worker from "../../src/worker/index";
import { LocalD1 } from "../../src/local/d1";
import { migrate } from "../../src/local/migrate";

const W = { authorization: "Bearer w", "content-type": "application/json" };
const R = { authorization: "Bearer r", "content-type": "application/json" };

function setup() {
  const db = new LocalD1(new Database(":memory:"));
  migrate(db);
  const env = { DB: db, WRITE_TOKEN: "w", READ_TOKEN: "r" } as unknown as Env;
  const call = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    const response = await worker.fetch(
      new Request(`http://x${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
      env,
    );
    return { status: response.status, data: (await response.json()) as any };
  };
  return { db, call };
}

const run = (id: string) => ({
  id, study: "s1", job: `job-${id}`, attempt: 1, state: "complete", phase: "measured",
  model: "m", context: 2048, variant: "baseline", variant_config: { name: "baseline" },
  mode: "free", repeat_index: 0, case_id: "c1", category: "chain", split: "dev",
  trace: "/t.jsonl", status: "success", wall_ms: 12.5,
});

const study = {
  definition: { suite: "t" },
  cases: [{ id: "c1", hash: "h", category: "chain", split: "dev", tags: [], definition: { id: "c1" } }],
};

describe("local server", () => {
  it("migrations apply once", () => {
    const { db } = setup();
    expect(migrate(db)).toEqual([]);
  });

  it("enforces token scopes", async () => {
    const { call } = setup();
    expect((await call("GET", "/v1/runs", {})).status).toBe(401);
    expect((await call("GET", "/v1/runs", W)).status).toBe(403);
    expect((await call("POST", "/v1/runs", R, {})).status).toBe(403);
  });

  it("stores an attempt idempotently and reads it back", async () => {
    const { call } = setup();
    expect((await call("PUT", "/v1/studies/s1", W, study)).status).toBe(200);
    const payload = {
      run: run("r1"),
      turns: [{ idx: 0, parse_status: "ok", raw_text: "hi", leading_text: true }],
      tool_calls: [{ idx: 0, turn: 0, tool: "t", arguments: { a: 1 }, valid: true, ok: true }],
      checks: [{ idx: 0, kind: "k", label: "l", passed: true }],
      samples: [{ idx: 0, t_ms: 1 }, { idx: 1, t_ms: 2 }],
    };
    expect((await call("POST", "/v1/runs", W, payload)).data.inserted).toBe(6);
    expect((await call("POST", "/v1/runs", W, payload)).data.inserted).toBe(0);
    const rows = (await call("GET", "/v1/runs", R)).data.rows;
    expect(rows.map((r: any) => r.id)).toEqual(["r1"]);
    expect((await call("GET", "/v1/views/v_run_summary", R)).status).toBe(200);
  });

  it("rolls back a run whose study is unknown", async () => {
    const { call } = setup();
    const response = await call("POST", "/v1/runs", W, { run: run("r2") });
    expect(response.status).toBe(409);
    expect((await call("GET", "/v1/runs", R)).data.rows).toEqual([]);
  });
});
