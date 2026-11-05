import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError, type Client } from "../../src/cli/client";
import type { JudgeConfig } from "../../src/cli/config";
import * as judge from "../../src/cli/judge";
import type { Completion, Transport } from "../../src/cli/llm";
import { Rubric } from "../../src/cli/rubric";

const rubric = await Rubric.load(join(import.meta.dir, "../../rubrics/retrieval_summary.toml"));
const rubrics = new Map([[rubric.name, rubric]]);
const config = { model: "m", provider: "p", max_tokens: 100, max_requests: 10, structured: "output_config" } as JudgeConfig;

const goodContent = JSON.stringify({
  dimensions: Object.fromEntries(rubric.data.dimensions.map((d) => [
    d.name, { score: 4, reason: "Supported by the source.", evidence_ids: ["s1"] },
  ])),
  unsupported_claims: [], insufficient_evidence: false, insufficient_evidence_reason: "",
});

function completion(content: string, finished = true): Completion {
  return {
    content, finished, responseId: "id", model: "m", provider: "p",
    promptTokens: 10, completionTokens: 5, cost: 0.001,
  };
}

class FakeTransport implements Transport {
  calls = 0;
  constructor(private readonly replies: Completion[]) {}
  async complete(): Promise<Completion> {
    return this.replies[Math.min(this.calls++, this.replies.length - 1)];
  }
}

function fakeClient(pending: any[]) {
  const stored = new Map<string, any>();
  const log: { path: string; body: any }[] = [];
  const client = {
    get: async (path: string) => {
      if (path === "/v1/judge/pending") return { rows: pending, next: null };
      const key = path.split("/").pop()!;
      if (stored.has(key)) return { response: stored.get(key) };
      throw new ApiError(404, "not_found", "none");
    },
    post: async (path: string, body: any) => {
      log.push({ path, body });
      if (path === "/v1/judgments") stored.set(body.cache_key, body.response);
      return {};
    },
    put: async (path: string, body: any) => {
      log.push({ path, body });
      return {};
    },
  } as unknown as Client;
  return { client, log, stored };
}

const pendingRow = (id: string) => ({
  id, study: "s1", answer: "1 GB [s1]", evidence: '[{"source_id":"s1","text":"1 GB"}]',
  final_state: "{}", calls: "[]",
  case: JSON.stringify({ id: "c", scope: { prompt: "p" }, judge: { rubric: "retrieval_summary", handoff: ["prompt", "answer", "evidence"], required_facts: [] } }),
});

test("judges pending attempts, logs calls and stores provisional verdicts", async () => {
  const { client, log } = fakeClient([pendingRow("r1")]);
  const transport = new FakeTransport([completion(goodContent)]);
  const summary = await judge.run(client, transport, config, rubrics);
  expect(summary).toMatchObject({ judged: 1, cached: 0, unscored: 0, requests: 1, provisional: true });
  const judgment = log.find((l) => l.path === "/v1/judgments")!.body;
  expect(judgment.response.verdict).toBe("pass");
  expect(judgment.response.provisional).toBe(true);
  expect(judgment.rubric).toBe("retrieval_summary-v1");
  const calls = log.find((l) => l.path === "/v1/judge_calls")!.body;
  expect(calls).toMatchObject({ run_id: "r1", purpose: "run" });
  expect(calls.calls[0]).toMatchObject({ ok: true, cost: 0.001, prompt_tokens: 10 });
});

test("an identical packet is served from the cache", async () => {
  const { client } = fakeClient([pendingRow("r1"), pendingRow("r2")]);
  const transport = new FakeTransport([completion(goodContent)]);
  const summary = await judge.run(client, transport, config, rubrics);
  expect(summary.cached).toBe(1);
  expect(transport.calls).toBe(1);
});

test("two failed attempts give an unscored verdict that is not cached", async () => {
  const { client, log } = fakeClient([pendingRow("r1")]);
  const transport = new FakeTransport([completion("not json"), completion(goodContent, false)]);
  const summary = await judge.run(client, transport, config, rubrics);
  expect(summary).toMatchObject({ unscored: 1, requests: 2 });
  const judgment = log.find((l) => l.path === "/v1/judgments")!.body;
  expect(judgment.response.verdict).toBe("unscored");
  expect(judgment.cache_key).toMatch(/-\d+/);
  const calls = log.find((l) => l.path === "/v1/judge_calls")!.body.calls;
  expect(calls.map((c: any) => c.ok)).toEqual([false, false]);
});

test("the request budget stops the pass", async () => {
  const rows = [1, 2, 3].map((n) => ({ ...pendingRow(`r${n}`), answer: `answer ${n}` }));
  const { client } = fakeClient(rows);
  const transport = new FakeTransport([completion(goodContent)]);
  const summary = await judge.run(client, transport, { ...config, max_requests: 2 }, rubrics);
  expect(summary.requests).toBe(2);
  expect(summary.judged).toBe(2);
});

test("an unconfigured model is an error", async () => {
  const { client } = fakeClient([]);
  await expect(judge.run(client, new FakeTransport([]), { ...config, model: "" }, rubrics)).rejects.toThrow("explicitly");
});

test("calibration needs a named reviewer and passes only on close agreement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "a2e-cal-"));
  const [unreviewed, ok, badPath] = ["unreviewed", "ok", "bad"].map((n) => join(dir, `${n}.json`));
  await Bun.write(unreviewed, JSON.stringify({ cases: [] }));
  const { client } = fakeClient([]);
  await expect(
    judge.run(client, new FakeTransport([]), config, rubrics, { calibration: unreviewed }),
  ).rejects.toThrow("named human reviewer");

  const packet = { evidence: [{ source_id: "s1", text: "x" }] };
  const scores = Object.fromEntries(rubric.data.dimensions.map((d) => [d.name, 4]));
  const set = {
    reviewed_by: "A. Reviewer", rubric: "retrieval_summary",
    cases: Array.from({ length: 4 }, () => ({ packet, expected_verdict: "pass", scores })),
  };
  await Bun.write(ok, JSON.stringify(set));
  const passing = fakeClient([pendingRow("r1")]);
  const summary = await judge.run(passing.client, new FakeTransport([completion(goodContent)]), config, rubrics, {
    calibration: ok,
  });
  expect(summary.calibration?.passed).toBe(true);
  expect(summary.provisional).toBe(false);
  const calibrationCalls = passing.log.filter((l) => l.path === "/v1/judge_calls" && l.body.purpose === "calibration");
  expect(calibrationCalls.length).toBe(4);
  expect(calibrationCalls[0].body.run_id).toBeNull();

  const bad = JSON.stringify({ ...set, cases: set.cases.map((c) => ({ ...c, expected_verdict: "fail", scores: Object.fromEntries(Object.keys(scores).map((k) => [k, 0])) })) });
  await Bun.write(badPath, bad);
  await expect(
    judge.run(fakeClient([]).client, new FakeTransport([completion(goodContent)]), config, rubrics, { calibration: badPath }),
  ).rejects.toThrow("calibration failed");
});
