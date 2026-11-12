import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import schema1 from "../../migrations/0001_schema.sql?raw";
import schema3 from "../../migrations/0003_scoring_fields.sql?raw";
import schema5 from "../../migrations/0005_turn_call_text.sql?raw";

const W = { authorization: "Bearer w-token", "content-type": "application/json" };
const R = { authorization: "Bearer r-token", "content-type": "application/json" };

async function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const response = await exports.default.fetch(`http://x${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as any };
}

const run = (id: string, over: Record<string, unknown> = {}) => ({
  id, study: "s1", job: `job-${id}`, attempt: 1, state: "complete", phase: "measured",
  model: "m", context: 2048, variant: "baseline", variant_config: { name: "baseline" },
  mode: "free", repeat_index: 0, case_id: "c1", category: "chain", split: "dev",
  trace: "/t.jsonl", status: "success", wall_ms: 12.5, ...over,
});

beforeAll(async () => {
  const statements = `${schema1}\n${schema3}\n${schema5}`.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
  for (const sql of statements) await env.DB.prepare(sql).run();
  await call("PUT", "/v1/studies/s1", W, {
    definition: { suite: "t" },
    cases: [{ id: "c1", hash: "h", category: "chain", split: "dev", tags: [], definition: { id: "c1" } }],
  });
});

describe("auth", () => {
  it("rejects missing, wrong and cross-scope tokens", async () => {
    expect((await call("GET", "/v1/runs", {})).status).toBe(401);
    expect((await call("GET", "/v1/runs", { authorization: "Bearer nope" })).status).toBe(403);
    expect((await call("GET", "/v1/runs", W)).status).toBe(403);
    expect((await call("POST", "/v1/runs", R, {})).status).toBe(403);
  });
});

describe("writes", () => {
  it("stores an attempt with children and is idempotent on retry", async () => {
    const payload = {
      run: run("r1"),
      turns: [{ idx: 0, parse_status: "ok", raw_text: "hi", leading_text: "ok, calling" }],
      tool_calls: [{ idx: 0, turn: 0, tool: "t", arguments: { a: 1 }, valid: true, ok: true, output: "42", output_truncated: false }],
      checks: [{ idx: 0, kind: "k", label: "l", passed: true }],
      samples: [{ idx: 0, t_ms: 1 }, { idx: 1, t_ms: 2 }],
    };
    const first = await call("POST", "/v1/runs", W, payload);
    expect(first.status).toBe(200);
    expect(first.data.inserted).toBe(1 + 1 + 1 + 1 + 2);
    const again = await call("POST", "/v1/runs", W, payload);
    expect(again.data.inserted).toBe(0);
    const calls = await call("GET", "/v1/tool_calls?run_id=r1", R);
    expect(calls.data.rows[0]).toMatchObject({ valid: 1, ok: 1, arguments: '{"a":1}', output: "42", output_truncated: 0 });
    const turns = await call("GET", "/v1/turns?run_id=r1", R);
    expect(turns.data.rows[0]).toMatchObject({ leading_text: "ok, calling" });
    const samples = await call("GET", "/v1/samples?run_id=r1", R);
    expect(samples.data.rows).toHaveLength(2);
  });

  it("stores a truncated tool output flag and leaves the new text columns null when omitted", async () => {
    await call("POST", "/v1/runs", W, {
      run: run("t1"),
      turns: [{ idx: 0, parse_status: "ok" }],
      tool_calls: [
        { idx: 0, turn: 0, tool: "t", arguments: {}, valid: true, ok: true, output: "cut", output_truncated: true },
        { idx: 1, turn: 0, tool: "t", arguments: {}, valid: false, ok: false },
      ],
    });
    const calls = await call("GET", "/v1/tool_calls?run_id=t1", R);
    const [first, second] = calls.data.rows.sort((a: any, b: any) => a.idx - b.idx);
    expect(first).toMatchObject({ output: "cut", output_truncated: 1 });
    expect(second).toMatchObject({ output: null, output_truncated: null });
    const turns = await call("GET", "/v1/turns?run_id=t1", R);
    expect(turns.data.rows[0].leading_text).toBeNull();
  });

  it("stores an empty leading text and a long tool output unchanged", async () => {
    const long = "x".repeat(50_000);
    await call("POST", "/v1/runs", W, {
      run: run("t2"),
      turns: [{ idx: 0, parse_status: "ok", leading_text: "" }],
      tool_calls: [{ idx: 0, turn: 0, tool: "t", arguments: {}, valid: true, ok: true, output: long }],
    });
    expect((await call("GET", "/v1/turns?run_id=t2", R)).data.rows[0].leading_text).toBe("");
    expect((await call("GET", "/v1/tool_calls?run_id=t2", R)).data.rows[0].output).toBe(long);
  });

  it("rejects text columns of the wrong type and stores nothing for the attempt", async () => {
    const badTurn = { run: run("t3"), turns: [{ idx: 0, parse_status: "ok", leading_text: 5 }] };
    expect((await call("POST", "/v1/runs", W, badTurn)).status).toBe(400);
    const badCall = {
      run: run("t4"),
      tool_calls: [{ idx: 0, turn: 0, tool: "t", arguments: {}, valid: true, ok: true, output: { a: 1 } }],
    };
    expect((await call("POST", "/v1/runs", W, badCall)).status).toBe(400);
    expect((await call("GET", "/v1/runs?study=s1&case_id=c1", R)).data.rows.some((r: any) => ["t3", "t4"].includes(r.id))).toBe(false);
  });

  it("rolls back the whole attempt when a child row violates a constraint", async () => {
    const bad = { run: run("r2"), samples: [{ idx: 0, t_ms: 1, load_id: "missing-load" }] };
    const response = await call("POST", "/v1/runs", W, bad);
    expect(response.status).toBe(400);
    const orphan = {
      run: run("r2", { study: "unknown-study" }),
      turns: [{ idx: 0, parse_status: "ok" }],
    };
    expect((await call("POST", "/v1/runs", W, orphan)).status).toBe(409);
    const rows = await call("GET", "/v1/runs?study=unknown-study", R);
    expect(rows.data.rows).toHaveLength(0);
    expect((await call("GET", "/v1/turns?run_id=r2", R)).data.rows).toHaveLength(0);
  });

  it("rejects unknown fields and missing required fields", async () => {
    const extra = await call("POST", "/v1/runs", W, { run: { ...run("r3"), surprise: 1 } });
    expect(extra.status).toBe(400);
    const { model: _model, ...missing } = run("r3");
    expect((await call("POST", "/v1/runs", W, { run: missing })).status).toBe(400);
  });

  it("splits large sample sets across statements", async () => {
    const samples = Array.from({ length: 6000 }, (_, i) => ({ idx: i, t_ms: i, throttled: "x".repeat(40) }));
    await call("POST", "/v1/runs", W, { run: run("r4") });
    const response = await call("POST", "/v1/runs/r4/samples", W, { samples });
    expect(response.data.inserted).toBe(6000);
    const count = await env.DB.prepare("SELECT count(*) n FROM samples WHERE run_id='r4'").first<{ n: number }>();
    expect(count?.n).toBe(6000);
  });
});

describe("reads", () => {
  it("paginates with a keyset cursor", async () => {
    for (const id of ["p1", "p2", "p3"]) await call("POST", "/v1/runs", W, { run: run(id) });
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const page: any = await call("GET", `/v1/runs?study=s1&limit=2${after ? `&after=${after}` : ""}`, R);
      seen.push(...page.data.rows.map((r: any) => r.id));
      after = page.data.next;
    } while (after);
    expect(seen).toEqual([...seen].sort());
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain("p3");
  });

  it("serves the summary view with light columns", async () => {
    const view = await call("GET", "/v1/views/v_run_summary?light=1&study=s1", R);
    expect(view.status).toBe(200);
    expect(view.data.rows[0]).not.toHaveProperty("answer");
    expect(view.data.rows[0]).toHaveProperty("passed");
  });

  it("keeps the scoring fields in the light summary view", async () => {
    const scoring = { milestone_score: 0.5, attempted_calls: 3, abstained: false, expected_calls: 2 };
    expect((await call("POST", "/v1/runs", W, { run: run("sc1", scoring) })).status).toBe(200);
    const view = await call("GET", "/v1/views/v_run_summary?light=1&study=s1", R);
    const row = view.data.rows.find((r: any) => r.id === "sc1");
    expect(row).toMatchObject({ milestone_score: 0.5, attempted_calls: 3, abstained: 0, expected_calls: 2 });
  });

  it("stores null scoring fields when the runner leaves them out", async () => {
    await call("POST", "/v1/runs", W, { run: run("sc2") });
    const view = await call("GET", "/v1/views/v_run_summary?light=1&study=s1", R);
    const row = view.data.rows.find((r: any) => r.id === "sc2");
    expect(row).toMatchObject({ milestone_score: null, attempted_calls: null, abstained: null, expected_calls: null });
  });
});

describe("judging", () => {
  it("lists awaiting attempts, stores a judgment and flips pending to passed", async () => {
    await call("POST", "/v1/runs", W, {
      run: run("j1", { status: "awaiting_judge", answer: "a", evidence: [{ source_id: "s1" }], final_state: { files: {} } }),
      tool_calls: [{ idx: 0, turn: 0, tool: "web", arguments: {}, valid: true, ok: true }],
    });
    const pending = await call("GET", "/v1/judge/pending?study=s1", R);
    const item = pending.data.rows.find((r: any) => r.id === "j1");
    expect(JSON.parse(item.calls)[0]).toMatchObject({ tool: "web", ok: 1 });
    const before = await call("GET", "/v1/views/v_run_summary?light=1&study=s1", R);
    expect(before.data.rows.find((r: any) => r.id === "j1").pending).toBe(1);

    const stored = await call("POST", "/v1/judgments", R, {
      run_id: "j1", cache_key: "k1", rubric: "retrieval_summary-v1", config: { model: "m" },
      response: { verdict: "pass", provisional: false },
    });
    expect(stored.status).toBe(200);
    const after = await call("GET", "/v1/views/v_run_summary?light=1&study=s1", R);
    const row = after.data.rows.find((r: any) => r.id === "j1");
    expect(row).toMatchObject({ pending: 0, passed: 1, verdict: "pass" });
    expect((await call("GET", "/v1/judgments/k1", R)).data.response.verdict).toBe("pass");
  });

  it("records judge calls, including calibration calls without a run", async () => {
    const saved = await call("POST", "/v1/judge_calls", R, {
      purpose: "calibration", rubric: "retrieval_summary-v1",
      calls: [{ attempt: 0, ok: true, model: "m", cost: 0.01 }],
    });
    expect(saved.data.inserted).toBe(1);
    const rows = await call("GET", "/v1/judge_calls?purpose=calibration", R);
    expect(rows.data.rows[0].run_id).toBeNull();
  });

  it("freezes the judge configuration per study", async () => {
    expect((await call("PUT", "/v1/studies/s1/judge_config", R, { config: "abc" })).status).toBe(200);
    expect((await call("PUT", "/v1/studies/s1/judge_config", R, { config: "abc" })).status).toBe(200);
    expect((await call("PUT", "/v1/studies/s1/judge_config", R, { config: "different" })).status).toBe(409);
  });
});
