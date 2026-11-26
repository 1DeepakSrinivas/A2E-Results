import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import schema1 from "../../migrations/0001_schema.sql?raw";
import schema2 from "../../migrations/0002_power_modeled.sql?raw";
import schema3 from "../../migrations/0003_scoring_fields.sql?raw";
import power from "../../migrations/0004_power_modeled.sql?raw";
import schema5 from "../../migrations/0005_turn_call_text.sql?raw";
import schema6 from "../../migrations/0006_count_provisional_verdicts.sql?raw";
import schema7 from "../../migrations/0007_one_outcome_rule.sql?raw";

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
  const statements = `${schema1}\n${schema2}\n${schema3}\n${power}\n${schema5}\n${schema6}\n${schema7}`.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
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
      turns: [{ idx: 0, parse_status: "ok", raw_text: "hi", leading_text: true }],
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
    expect(turns.data.rows[0]).toMatchObject({ leading_text: 1 });
    const samples = await call("GET", "/v1/samples?run_id=r1", R);
    expect(samples.data.rows).toHaveLength(2);
  });

  it("stores a truncated tool output flag and leaves omitted turn flags and tool output null", async () => {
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

  it("stores a false leading text flag and keeps long tool output unchanged", async () => {
    const long = "x".repeat(50_000);
    await call("POST", "/v1/runs", W, {
      run: run("t2"),
      turns: [{ idx: 0, parse_status: "ok", leading_text: false }],
      tool_calls: [{ idx: 0, turn: 0, tool: "t", arguments: {}, valid: true, ok: true, output: long }],
    });
    expect((await call("GET", "/v1/turns?run_id=t2", R)).data.rows[0].leading_text).toBe(0);
    expect((await call("GET", "/v1/tool_calls?run_id=t2", R)).data.rows[0].output).toBe(long);
  });

  it("rejects mistyped turn flags and tool output and stores nothing for the attempt", async () => {
    const badTurn = { run: run("t3"), turns: [{ idx: 0, parse_status: "ok", leading_text: "ok, calling" }] };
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

describe("power", () => {
  it("keeps modeled and measured energy apart and leaves missing power null", async () => {
    await call("PUT", "/v1/studies/pi", W, { definition: { device: "pi3bplus" } });
    await call("PUT", "/v1/studies/mac", W, { definition: { device: "mac" } });
    const scope = "modeled: Joular rbp3b+1.3 polynomial of whole-system CPU usage; not measured, error unknown on this unit";
    const put = (id: string, study: string, over: Record<string, unknown>) =>
      call("POST", "/v1/runs", W, { run: run(id, { study, ...over }) });
    expect((await put("pw1", "pi", { energy_j: 10, power_scope: scope, cpu_time_ms: 2000 })).status).toBe(200);
    await put("pw2", "pi", { energy_j: 20, power_scope: scope, cpu_time_ms: 4000 });
    await put("pw3", "mac", { energy_j: 100, power_scope: "system", cpu_time_ms: 1000 });
    await put("pw4", "mac", { status: "failed" });

    const pi = await call("GET", "/v1/views/v_resources?study=pi", R);
    expect(pi.data.rows).toHaveLength(1);
    expect(pi.data.rows[0]).toMatchObject({
      device: "pi3bplus", power_modeled: 1, successes: 2, energy_reported: 2, cpu_reported: 2,
      joules_per_success: 15, cpu_seconds_per_success: 3,
    });
    const mac = await call("GET", "/v1/views/v_resources?study=mac", R);
    expect(mac.data.rows[0]).toMatchObject({ device: "mac", power_modeled: 0, joules_per_success: 100 });

    const none = await call("POST", "/v1/runs", W, { run: run("pw5", { study: "mac", job: "other", variant: "v2" }) });
    expect(none.status).toBe(200);
    const bare = await call("GET", "/v1/views/v_resources?study=mac", R);
    const row = bare.data.rows.find((r: any) => r.variant === "v2");
    expect(row.energy_j).toBeNull();
    expect(row.joules_per_success).toBeNull();
    const runs = await call("GET", "/v1/runs?study=mac&case_id=c1", R);
    expect(runs.data.rows.find((r: any) => r.id === "pw5").energy_j).toBeNull();
  });

  it("computes each per-success cost over the scored attempts that have its reading", async () => {
    const study = "power-coverage";
    await call("PUT", `/v1/studies/${study}`, W, { definition: { device: "mac" } });
    const put = (id: string, over: Record<string, unknown>) =>
      call("POST", "/v1/runs", W, { run: run(id, { study, power_scope: "system", ...over }) });
    expect((await put("pc1", { energy_j: 20, cpu_time_ms: 4000 })).status).toBe(200);
    expect((await put("pc2", {})).status).toBe(200);
    expect((await put("pc3", { variant: "energy-only", energy_j: 20 })).status).toBe(200);
    expect((await put("pc4", { variant: "energy-only", energy_j: 0 })).status).toBe(200);

    const view = await call("GET", `/v1/views/v_resources?study=${study}`, R);
    expect(view.data.rows.find((r: any) => r.variant === "baseline")).toMatchObject({
      successes: 2, energy_j: 20, energy_reported: 1, energy_scored: 1, cpu_reported: 1,
      joules_per_success: 20, cpu_seconds_per_success: 4,
    });
    expect(view.data.rows.find((r: any) => r.variant === "energy-only")).toMatchObject({
      successes: 2, energy_reported: 2, cpu_reported: 0,
      joules_per_success: 10, cpu_seconds_per_success: null,
    });
  });
});

describe("power filters", () => {
  const scope = "modeled: Joular rbp3b+1.3 polynomial of whole-system CPU usage";
  const put = (id: string, study: string, over: Record<string, unknown>) =>
    call("POST", "/v1/runs", W, { run: run(id, { study, ...over }) });

  it("filters v_resources by device and by power_modeled", async () => {
    await call("PUT", "/v1/studies/pf-pi", W, { definition: { device: "pi3bplus" } });
    await call("PUT", "/v1/studies/pf-mac", W, { definition: { device: "mac" } });
    await put("pf1", "pf-pi", { energy_j: 5, power_scope: scope });
    await put("pf2", "pf-mac", { energy_j: 7, power_scope: "system" });
    const pi = await call("GET", "/v1/views/v_resources?device=pi3bplus", R);
    expect(pi.data.rows.length).toBeGreaterThan(0);
    expect(pi.data.rows.every((r: any) => r.device === "pi3bplus" && r.power_modeled === 1)).toBe(true);
    const measured = await call("GET", "/v1/views/v_resources?power_modeled=0&study=pf-mac", R);
    expect(measured.data.rows).toHaveLength(1);
    expect(measured.data.rows[0]).toMatchObject({ device: "mac", power_modeled: 0 });
    expect((await call("GET", "/v1/views/v_resources?power_modeled=1&study=pf-mac", R)).data.rows).toHaveLength(0);
  });

  it("treats a missing power scope as not modeled and exposes the flag on runs and the light view", async () => {
    await put("pf3", "pf-mac", { job: "pf3-job" });
    const runs = await call("GET", "/v1/runs?study=pf-mac", R);
    expect(runs.data.rows.find((r: any) => r.id === "pf3").power_modeled).toBe(0);
    expect(runs.data.rows.find((r: any) => r.id === "pf2").power_modeled).toBe(0);
    const light = await call("GET", "/v1/views/v_run_summary?light=1&study=pf-pi", R);
    expect(light.data.rows.find((r: any) => r.id === "pf1").power_modeled).toBe(1);
  });

  it("does not count failed attempts as successes in joules per success", async () => {
    await call("PUT", "/v1/studies/pf-fail", W, { definition: { device: "pi3bplus" } });
    await put("pf4", "pf-fail", { energy_j: 10, power_scope: scope });
    await put("pf5", "pf-fail", { energy_j: 30, power_scope: scope, status: "failed", job: "pf5-job" });
    const view = await call("GET", "/v1/views/v_resources?study=pf-fail", R);
    expect(view.data.rows[0]).toMatchObject({ attempts: 2, successes: 1, energy_j: 40, joules_per_success: 40 });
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

    const stored = await call("POST", "/v1/judgments", W, {
      run_id: "j1", cache_key: "k1", rubric: "retrieval_summary-v1", config: { model: "m" },
      response: { verdict: "pass", provisional: false },
    });
    expect(stored.status).toBe(200);
    const after = await call("GET", "/v1/views/v_run_summary?light=1&study=s1", R);
    const row = after.data.rows.find((r: any) => r.id === "j1");
    expect(row).toMatchObject({ pending: 0, passed: 1, verdict: "pass" });
    expect((await call("GET", "/v1/judgments/k1", R)).data.response.verdict).toBe("pass");
  });

  it("counts a provisional verdict as scored and keeps it marked", async () => {
    await call("POST", "/v1/runs", W, { run: run("j2", { status: "awaiting_judge" }) });
    await call("POST", "/v1/judgments", W, {
      run_id: "j2", cache_key: "k2", rubric: "retrieval_summary-v1", config: { model: "m" },
      response: { verdict: "pass", provisional: true },
    });
    const view = await call("GET", "/v1/views/v_run_summary?light=1&study=s1", R);
    expect(view.data.rows.find((r: any) => r.id === "j2")).toMatchObject({ pending: 0, passed: 1, provisional: 1 });
  });

  it("records judge calls, including calibration calls without a run", async () => {
    const saved = await call("POST", "/v1/judge_calls", W, {
      purpose: "calibration", rubric: "retrieval_summary-v1",
      calls: [{ attempt: 0, ok: true, model: "m", cost: 0.01 }],
    });
    expect(saved.data.inserted).toBe(1);
    const rows = await call("GET", "/v1/judge_calls?purpose=calibration", R);
    expect(rows.data.rows[0].run_id).toBeNull();
  });

  it("freezes the judge configuration per study", async () => {
    expect((await call("PUT", "/v1/studies/s1/judge_config", W, { config: "abc" })).status).toBe(200);
    expect((await call("PUT", "/v1/studies/s1/judge_config", W, { config: "abc" })).status).toBe(200);
    expect((await call("PUT", "/v1/studies/s1/judge_config", W, { config: "different" })).status).toBe(409);
  });

  it("rejects judge writes made with the read token", async () => {
    expect((await call("POST", "/v1/judgments", R, {})).status).toBe(403);
    expect((await call("POST", "/v1/judge_calls", R, {})).status).toBe(403);
    expect((await call("PUT", "/v1/studies/s1/judge_config", R, { config: "abc" })).status).toBe(403);
  });
});
