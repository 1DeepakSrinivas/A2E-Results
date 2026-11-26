import { describe, test, expect } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attempt,
  latestMeasured,
  outcome,
  sampleMetric,
  summarize,
  type Study,
} from "../../src/cli/diagnostics/metrics";
import {
  analyze,
  generateDiagnostics,
  renderDiagnostics,
} from "../../src/cli/diagnostics";
import { generate } from "../../src/cli/report";
import { enrich } from "../../src/cli/diagnostics/data";
import { Back, wizard } from "../../src/cli/interactive/navigation";
import type { Client } from "../../src/cli/client";
const row = (id: string, extra = {}) => ({
  id,
  study: "s",
  case_id: id,
  model: "m",
  context: 2048,
  variant: "autonomous",
  phase: "measured",
  state: "complete",
  status: "success",
  passed: 1,
  wall_ms: 1000,
  ...extra,
});
const study = (rows: any[] = []): Study => ({
  id: "s",
  definition: {
    device: "pi",
    runtime: { sample_ms: 100 },
    suite: { name: "test" },
  },
  rows,
});
const a = (r: any, samples: any[] = []) => attempt(r, study(), samples, [], []);

describe("edge diagnostics", () => {
  test("time averages use elapsed time rather than number of samples", () => {
    const m = sampleMetric(
      [
        { t_ms: 0, temperature_c: 20 },
        { t_ms: 100, temperature_c: 40 },
        { t_ms: 1000, temperature_c: 60 },
      ],
      "temperature_c",
      1000,
      1000,
    );
    expect(m.mean).toBe(48);
    expect(m.peak).toBe(60);
    expect(m.coverage).toBe(1);
    expect(m.delta).toBe(40);
  });
  test("missing samples and long gaps do not become zeros or interpolated readings", () => {
    const m = sampleMetric(
      [
        { t_ms: 0, temperature_c: 40 },
        { t_ms: 500, temperature_c: null },
        { t_ms: 1000, temperature_c: 60 },
        { t_ms: 5000, temperature_c: 80 },
      ],
      "temperature_c",
      5000,
      1000,
    );
    expect(m.mean).toBeNull();
    expect(m.observedMs).toBe(0);
    expect(m.peak).toBe(80);
    expect(
      sampleMetric(
        [{ t_ms: 0, temperature_c: 40 }],
        "temperature_c",
        1000,
        1000,
      ).mean,
    ).toBeNull();
  });
  test("combined peak comes from simultaneous readings", () => {
    const x = a(row("x"), [
      { t_ms: 0, harness_bytes: 100, inference_bytes: 500 },
      { t_ms: 1000, harness_bytes: 400, inference_bytes: 100 },
    ]);
    expect(x.resources.combined_bytes.peak).toBe(600);
    expect(x.resources.combined_bytes.mean).toBe(550);
    expect(
      x.resources.harness_bytes.peak! + x.resources.inference_bytes.peak!,
    ).toBe(900);
  });
  test("legacy peaks survive without fabricating time averages or zero latency", () => {
    const x = a(row("x", { combined_peak_bytes: 1000 }));
    expect(x.resources.combined_bytes.peak).toBe(1000);
    expect(x.resources.combined_bytes.mean).toBeNull();
    const failed = a(
      row("load", {
        wall_ms: 0,
        combined_peak_bytes: 0,
        status: "infrastructure_failure",
      }),
    );
    expect(failed.wall_ms).toBeNull();
    expect(failed.resources.combined_bytes.peak).toBeNull();
  });
  test("resource evidence survives missing wall time without inventing coverage", () => {
    const x = a(row("x", { wall_ms: null, combined_peak_bytes: 500 }), [
      { t_ms: 0, temperature_c: 40 },
      { t_ms: 1000, temperature_c: 50 },
    ]);
    const m = summarize([x]);
    expect(m.resources.temperature_c.mean).toBe(45);
    expect(m.resources.temperature_c.coverage).toBeNull();
    expect(m.resources.combined_bytes.maxPeak).toBe(500);
    expect(m.completion.medianMs).toBeNull();
    expect(m.inferenceParts.inferenceWallShare).toBeNull();
  });
  test("completion excludes quick failures and total cost includes their execution", () => {
    const m = summarize([
      a(row("ok", { wall_ms: 10000 })),
      a(row("bad", { status: "timeout", passed: 0, wall_ms: 100 })),
    ]);
    expect(m.completion.medianMs).toBe(10000);
    expect(m.failureMedianMs).toBe(100);
    expect(m.totalSecondsPerSuccess).toBe(10.1);
    expect(m.deadline.find((x) => x.seconds === 5)?.rate).toBe(0);
    expect(
      summarize([a(row("bad", { passed: 0, status: "timeout" }))])
        .totalSecondsPerSuccess,
    ).toBeNull();
  });
  test("task weighting is unchanged by additional repeats", () => {
    const xs = [
      a(row("a"), [
        { t_ms: 0, temperature_c: 20 },
        { t_ms: 1000, temperature_c: 20 },
      ]),
      ...Array.from({ length: 9 }, (_, i) =>
        a(row(String(i), { case_id: "b" }), [
          { t_ms: 0, temperature_c: 60 },
          { t_ms: 1000, temperature_c: 60 },
        ]),
      ),
    ];
    expect(summarize(xs).resources.temperature_c.mean).toBe(40);
  });
  test("latest retry is chosen before phase filtering", () => {
    expect(
      latestMeasured([
        row("old", { job: "j", attempt: 1 }),
        row("new", { job: "j", attempt: 2, state: "interrupted" }),
      ]).map((r) => r.id),
    ).toEqual(["new"]);
    expect(latestMeasured([row("a"), row("b")])).toHaveLength(2);
    expect(
      outcome(row("x", { status: "awaiting_judge", passed: 0, verdict: null })),
    ).toBe("pending");
    // Matches v_run_summary: provisional verdicts are scored and partial is a failure
    expect(
      outcome(row("p", { status: "awaiting_judge", passed: 1, pending: 0, verdict: "pass", provisional: 1 })),
    ).toBe("passed");
    expect(
      outcome(row("q", { status: "awaiting_judge", passed: 0, pending: 0, verdict: "partial" })),
    ).toBe("failed");
  });
  test("prefill excludes cached tokens and timing components do not add inference twice", () => {
    const x = a(
      row("x", {
        prompt_tokens: 100,
        cached_tokens: 60,
        generated_tokens: 20,
        prefill_ms: 200,
        decode_ms: 500,
        http_ms: 800,
        tool_ms: 100,
        template_ms: 0,
        tokenize_ms: 0,
        parse_ms: 0,
        validate_ms: 0,
        tool_setup_ms: 0,
        harness_other_ms: 100,
      }),
    );
    expect(x.prefill_tokens_s).toBe(200);
    expect(x.decode_tokens_s).toBe(40);
    expect(x.http_residual_ms).toBe(100);
    expect(x.timingConsistent).toBe(true);
  });
  test("energy is separated by source and per success uses the attempts with a reading", () => {
    const xs = [
      a(row("a", { energy_j: 20, power_modeled: 0, power_scope: "device" })),
      a(row("b", { energy_j: null, power_modeled: 0, power_scope: "device" })),
    ];
    expect(summarize(xs).measuredEnergy.totalJ).toBeNull();
    const y = summarize([
      xs[0],
      a(row("b", { energy_j: 10, power_modeled: 1, power_scope: "assumed" })),
    ]);
    expect(y.measuredEnergy.totalJ).toBe(20);
    expect(y.modeledEnergy.totalJ).toBe(10);
    expect(y.measuredEnergy.perSuccessJ).toBe(20);
    expect(y.modeledEnergy.perSuccessJ).toBe(10);
    expect(summarize(xs).measuredEnergy).toMatchObject({ perSuccessJ: 20, covered: 1, scored: 2 });
  });
  test("sample loading is not limited to failed or first forty attempts", async () => {
    const paths: string[] = [];
    const client = {
      all: async (p: string) => {
        paths.push(p);
        return [];
      },
    } as unknown as Client;
    const result = await enrich(client, [
      study(Array.from({ length: 45 }, (_, i) => row(String(i)))),
    ]);
    expect(paths.filter((p) => p === "/v1/samples")).toHaveLength(45);
    expect(result[0].samples).toEqual([]);
  });
  test("full report produces matched variant and timing figures without a timeline", async () => {
    const dir = await mkdtemp(join(tmpdir(), "full-report-"));
    try {
      const timing = {
        http_ms: 800,
        tool_ms: 200,
        tool_setup_ms: 0,
        template_ms: 0,
        tokenize_ms: 0,
        parse_ms: 0,
        validate_ms: 0,
        harness_other_ms: 0,
      };
      const s = study([
        row("a", { ...timing, category: "simple" }),
        row("b", {
          ...timing,
          case_id: "a",
          category: "simple",
          variant: "guided",
          passed: 0,
          status: "timeout",
        }),
        row("c", {
          model: "no-passes",
          passed: 0,
          status: "resource_limit",
          failure_class: "resource_limit",
          reason: "request operation timed out",
          wall_ms: 300000,
        }),
        row("d", {
          model: "no-passes",
          passed: 0,
          status: "infrastructure_failure",
          reason: "cache_reset_failed",
          wall_ms: 0,
        }),
      ]);
      const client = {
        all: async (path: string) => {
          if (path === "/v1/studies")
            return [{ id: s.id, definition: JSON.stringify(s.definition) }];
          if (path === "/v1/views/v_run_summary") return s.rows;
          return [];
        },
      } as unknown as Client;
      const result = await generate(client, { study: "s", out: dir });
      const contents = await readFile(result.report, "utf8");
      expect(contents).toContain("Median completion (s)");
      expect(contents).toContain("no-passes / autonomous / 2048 | 0 / 1 / 1");
      expect(contents).toContain("No passes | 300.00");
      const detail = await readFile(join(dir, "studies/study-1.md"), "utf8");
      expect(detail).toContain("Excluded | Inference cache reset failed | 1");
      expect(detail).toContain("Failed | Timed out | 1");
      const timePlot = await readFile(
        join(dir, "plots/study-1-completion.svg"),
        "utf8",
      );
      expect(timePlot).toContain("Completed successfully: No passes");
      expect(timePlot).toContain("Ended in failure: 300.00 s");
      expect(contents).not.toContain("resource_timeline");
      expect(await readdir(dir)).not.toContain("legacy-report.md");
      const plot = (name: string) =>
        readFile(join(dir, `plots/study-1-${name}.svg`), "utf8");
      expect(await plot("outcomes")).toContain("0 of 1 run passed");
      expect(await plot("outcomes")).toContain("Out of time or budget");
      const matrix = await plot("tasks-outcome-1-1");
      expect(matrix).toContain("timed out");
      expect(matrix).toContain("not run");
      expect(detail).toContain("## Figures");
      expect(detail).toContain("How each condition's attempts ended");
      expect(
        await readFile(join(dir, "plots/study-1-variant-changes.svg"), "utf8"),
      ).toContain("-100.0 pp, 1 tasks");
      expect(await readFile(join(dir, "resources.csv"), "utf8")).toContain(
        '"conditions_with_mean"',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  test("v1 snapshots replay, retain missing data and produce SVG and CSV without per-task pages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "edge-report-"));
    try {
      const s = study([
        row("a", { model: "unknown <model>" }),
        row("b", { passed: 0, status: "timeout" }),
      ]);
      const snapshot = {
        version: 1,
        started: "then",
        finished: "now",
        studies: [s],
        examples: [],
      };
      const first = await renderDiagnostics(snapshot, { out: dir });
      expect(first.attempts).toBe(2);
      expect(
        (await readdir(join(dir, "plots"))).every((name) =>
          name.endsWith(".svg"),
        ),
      ).toBe(true);
      expect(
        await readFile(join(dir, "plots/study-1-completion.svg"), "utf8"),
      ).toContain("<svg");
      expect(await readdir(join(dir, "studies"))).toEqual(["study-1.md"]);
      expect(await readdir(dir)).not.toContain("tasks");
      expect(await readFile(join(dir, "tasks.csv"), "utf8")).toContain(
        '"task"',
      );
      expect(await readFile(first.report, "utf8")).toContain(
        "[Tasks](tasks.csv)",
      );
      const detail = await readFile(join(dir, "studies/study-1.md"), "utf8");
      expect(detail).toContain("unknown &lt;model&gt;");
      expect(detail).toContain("Architecture details are unavailable");
      expect(detail).not.toContain("NaN");
      const replay = await generateDiagnostics(undefined, {
        snapshot: join(dir, "snapshot.json"),
        out: join(dir, "replay"),
      });
      expect(await readFile(replay.report, "utf8")).toBe(
        await readFile(first.report, "utf8"),
      );
      expect(analyze(s)).toHaveLength(2);
      await expect(
        generateDiagnostics(undefined, {
          snapshot: join(dir, "snapshot.json"),
          out: dir,
        }),
      ).rejects.toThrow("preserve");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("menu navigation", () => {
  test("Back returns one step and preserves prior answers", async () => {
    let visits = 0;
    const saved: (string | undefined)[] = [];
    const result = await wizard<string>([
      async (old) => {
        saved.push(old);
        return "device";
      },
      async () => {
        if (visits++ === 0) throw new Back();
        return "suite";
      },
    ]);
    expect(saved).toEqual([undefined, "device"]);
    expect(result).toEqual(["device", "suite"]);
  });
  test("Back from first step returns to parent and errors remain errors", async () => {
    expect(
      await wizard([
        async () => {
          throw new Back();
        },
      ]),
    ).toBeUndefined();
    await expect(
      wizard([
        async () => {
          throw new Error("network failed");
        },
      ]),
    ).rejects.toThrow("network failed");
  });
});
