import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import PDFDocument from "pdfkit";
import svgToPdf from "svg-to-pdfkit";
import type { Client } from "../client";
import { compareTasks } from "../research/metrics";
import { parseJson, type Row } from "../util";
import { architecture } from "./architecture";
import { load, readSnapshot, type Snapshot } from "./data";
import {
  attempt,
  avg,
  condition,
  conditionLabel,
  groups,
  latestMeasured,
  summarize,
  type Attempt,
  type Study,
} from "./metrics";
import { plots } from "./plots";

const esc = (x: unknown) =>
  String(x ?? "unavailable")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("|", "&#124;")
    .replaceAll("\n", " ")
    .replaceAll("[", "&#91;")
    .replaceAll("]", "&#93;")
    .replaceAll("`", "&#96;");
const num = (x: number | null | undefined, digits = 2): string =>
  x == null ? "unavailable" : x.toFixed(digits);
const sec = (x: number | null) => num(x === null ? null : x / 1000);
const pct = (x: number | null) =>
  x === null ? "unavailable" : `${(x * 100).toFixed(1)}%`;
const mib = (x: number | null) => num(x === null ? null : x / 1048576);
const table = (headers: string[], rows: unknown[][]) =>
  `| ${headers.join(" | ")} |\n| ${headers.map(() => "---").join(" | ")} |\n${rows.map((r) => `| ${r.map(esc).join(" | ")} |`).join("\n")}\n\n`;
const csv = (rows: Row[]) => {
  if (!rows.length) return "";
  const keys = [...new Set(rows.flatMap(Object.keys))];
  const field = (x: unknown) => `"${String(x ?? "").replaceAll('"', '""')}"`;
  return (
    [
      keys.map(field).join(","),
      ...rows.map((r) => keys.map((k) => field(r[k])).join(",")),
    ].join("\n") + "\n"
  );
};
const byRun = (rows: Row[] = []) => new Map(groups(rows, (r) => r.run_id));
export function analyze(s: Study) {
  const samples = byRun(s.samples),
    calls = byRun(s.calls),
    turns = byRun(s.turns);
  return latestMeasured(s.rows).map((r) =>
    attempt(
      r,
      s,
      samples.get(r.id) ?? [],
      calls.get(r.id) ?? [],
      turns.get(r.id) ?? [],
    ),
  );
}
async function pdf(svg: string): Promise<Buffer> {
  const width = Number(svg.match(/width="([\d.]+)"/)?.[1] ?? 800),
    height = Number(svg.match(/height="([\d.]+)"/)?.[1] ?? 600);
  const doc = new PDFDocument({
    size: [width, height],
    margin: 0,
    info: {
      Title: "A2E edge agent diagnostics",
      CreationDate: new Date(0),
      ModDate: new Date(0),
    },
  });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((res, rej) => {
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => res(Buffer.concat(chunks)));
    doc.on("error", rej);
  });
  svgToPdf(doc, svg, 0, 0, { fontCallback: () => "Helvetica", assumePt: true });
  doc.end();
  return finished;
}
function resources(rows: Attempt[]) {
  const m = summarize(rows);
  return table(
    [
      "Resource",
      "Task-balanced mean",
      "Mean of task peaks",
      "Attempt p95 peak",
      "Maximum peak",
      "Tasks with mean",
      "Attempts with mean / peak",
      "Observed duration",
    ],
    Object.entries(m.resources).map(([key, r]) => {
      const f = key === "temperature_c" ? num : mib;
      return [
        key === "temperature_c"
          ? "Temperature (C)"
          : `${key.replace("_bytes", "")} memory (MiB)`,
        f(r.mean),
        f(r.meanPeak),
        f(r.p95Peak),
        f(r.maxPeak),
        `${r.tasks}/${m.tasks}`,
        `${r.meanAttempts}/${r.peakAttempts} of ${m.observed}`,
        pct(r.coverage),
      ];
    }),
  );
}
function diagnostic(rows: Attempt[]): string {
  const m = summarize(rows);
  const parts = Object.entries(m.components)
    .filter(([, v]) => v.meanMs !== null)
    .sort((a, b) => b[1].meanMs! - a[1].meanMs!);
  const largest = parts[0];
  let text = `Observed execution: ${m.observed}/${m.attempts} attempts. Success: ${m.successes}; failure: ${m.failures}; pending: ${m.pending}; excluded: ${m.excluded}; unknown: ${m.unknown}.\n\n`;
  if (largest)
    text += `The largest available task-averaged timing component is ${largest[0]} (${sec(largest[1].meanMs)} s; ${largest[1].available}/${m.observed} observed attempts). This is a diagnostic signal, not proof of a hardware bottleneck.\n\n`;
  const incomplete = rows.filter(
    (r) => r.observed && !r.timingConsistent,
  ).length;
  if (incomplete)
    text += `${incomplete} observed attempts have incomplete or non-reconciling timing components; avoid comparing component shares on different populations.\n\n`;
  const fail = groups(
    rows.filter((r) => r.outcome === "failed"),
    (r) => r.failure_class ?? r.reason ?? r.status ?? "unclassified",
  ).sort((a, b) => b[1].length - a[1].length);
  text += table(
    ["Failure class", "Attempts", "Median time spent, s"],
    fail.map(([key, rs]) => [
      key,
      rs.length,
      sec(summarize(rs).failureMedianMs),
    ]),
  );
  return text;
}
function taskDetails(s: Study, rs: Attempt[]): string {
  const definition = (s.cases ?? []).find((c) => c.id === rs[0].case_id);
  const d = parseJson(definition?.definition) ?? definition?.definition ?? {};
  let text = `# Task ${esc(rs[0].case_id)}\n\nStudy ${esc(s.id)}. Condition ${esc(conditionLabel(rs[0]))}. Case hash ${esc(definition?.hash)}.\n\n${esc(d.description ?? d.scope?.prompt ?? "Task description unavailable")}\n\n`;
  text += diagnostic(rs) + resources(rs);
  text += table(
    [
      "Attempt",
      "Outcome",
      "Reason",
      "Completion / elapsed s",
      "Model calls",
      "Tool calls",
      "Repairs",
      "Temperature mean / peak C",
      "Memory mean / peak MiB",
      "Throttle flags (raw)",
    ],
    rs.map((r) => [
      r.id,
      r.outcome,
      r.reason,
      sec(r.wall_ms),
      r.model_calls,
      r.tool_invocations,
      r.repairs,
      `${num(r.resources.temperature_c.mean)} / ${num(r.resources.temperature_c.peak)}`,
      `${mib(r.resources.combined_bytes.mean)} / ${mib(r.resources.combined_bytes.peak)}`,
      r.throttled,
    ]),
  );
  const ids = new Set(rs.map((r) => r.id));
  text +=
    "## Checks\n\n" +
    table(
      ["Attempt", "Kind", "Check", "Passed", "Failure class"],
      (s.checks ?? [])
        .filter((c) => ids.has(c.run_id))
        .map((c) => [c.run_id, c.kind, c.label, c.passed, c.failure_class]),
    );
  text +=
    "## Tool calls\n\n" +
    table(
      [
        "Attempt",
        "Turn",
        "Tool",
        "Arguments",
        "Valid",
        "OK",
        "Time ms",
        "Error",
      ],
      (s.calls ?? [])
        .filter((c) => ids.has(c.run_id))
        .map((c) => [
          c.run_id,
          c.turn,
          c.tool,
          c.arguments,
          c.valid,
          c.ok,
          c.ms,
          c.error,
        ]),
    );
  text +=
    "\nAbsent trace records mean unavailable evidence, not zero calls or zero errors. Duplicate-call counts are descriptive; repeated reads can be legitimate.\n";
  return text;
}
export interface Options {
  studies?: string;
  study?: string;
  snapshot?: string;
  out?: string;
  model?: string;
  variant?: string;
  category?: string;
  task?: string;
  baseline?: string;
}
export async function generateDiagnostics(
  client: Client | undefined,
  options: Options,
) {
  if (options.snapshot && (options.studies || options.study))
    throw new Error("Use snapshot or study selection, not both");
  const snapshot = options.snapshot
    ? await readSnapshot(options.snapshot)
    : await load(
        client!,
        (options.studies ?? options.study)
          ?.split(",")
          .map((x) => x.trim())
          .filter(Boolean),
      );
  return renderDiagnostics(snapshot, options);
}
export async function renderDiagnostics(
  snapshot: Snapshot,
  options: Options = {},
) {
  const out = options.out ?? join("reports", "edge-diagnostics");
  if (
    options.snapshot &&
    resolve(options.snapshot) === resolve(out, "snapshot.json")
  )
    throw new Error(
      "Choose a different output folder to preserve the input snapshot",
    );
  await mkdir(join(out, "plots"), { recursive: true });
  await mkdir(join(out, "tasks"), { recursive: true });
  const all = snapshot.studies.map((s) => ({
    s,
    rows: analyze(s).filter(
      (r) =>
        (!options.model || r.model === options.model) &&
        (!options.variant || r.variant === options.variant) &&
        (!options.category || r.category === options.category) &&
        (!options.task || r.case_id === options.task),
    ),
  }));
  const cross: unknown[][] = [],
    metrics: Row[] = [],
    attemptRows: Row[] = [],
    taskRows: Row[] = [],
    written: string[] = [];
  let body = "";
  const studyIndex: string[] = [];
  await mkdir(join(out, "studies"), { recursive: true });
  let serial = 0;
  for (const { s, rows } of all) {
    serial++;
    body = "";
    const suite = s.definition.suite?.name ?? "unknown suite",
      device = s.definition.device ?? "unknown device";
    body += `## ${esc(suite)} on ${esc(device)}\n\nStudy ${esc(s.id)}. ${rows.length} latest measured attempts after filters.\n\n`;
    body += diagnostic(rows);
    const gs = groups(rows, condition);
    body += table(
      ["Figure condition", "Model / variant / context / mode"],
      gs.map(([, rs], i) => [`C${i + 1}`, conditionLabel(rs[0])]),
    );
    const models = [...new Set(rows.map((r) => r.model))];
    body += "### Architecture and execution configuration\n\n";
    for (const model of models) {
      const a = architecture(model, s.definition);
      body += `**${esc(model)}**. ${a.profile ? esc(a.profile.architecture) : "Architecture unavailable for this identifier."}\n\n`;
      if (a.profile)
        body += `Reference: [publisher model card](${a.profile.source}), checked ${a.verifiedOn}. ${esc(a.match)}.\n\nHypothesis to test: ${esc(a.profile.implications)}\n\n`;
      body += table(
        ["Recorded artifact", "Value"],
        [
          ["ID", a.metadata.id],
          ["Source", a.metadata.source],
          ["Revision", a.metadata.revision],
          ["Quantization", a.metadata.quant],
          ["SHA-256", a.sha256],
          ["Adapter", a.metadata.adapter],
          ["Threads", a.runtime.threads],
          ["GPU layers", a.runtime.gpu_layers],
          [
            "Runtime / server",
            `${s.definition.runtime_version ?? "unknown"} / ${s.definition.runtime?.llama_commit ?? "unknown"}`,
          ],
        ],
      );
    }
    body += table(
      ["Model load", "Load time s", "Peak MiB", "Error"],
      (s.loads ?? []).map((l) => [
        l.model,
        sec(l.load_ms ?? null),
        mib(l.peak_bytes ?? null),
        l.error ?? "none recorded",
      ]),
    );
    body +=
      "### Suite resource summary\n\nThe suite mean gives each condition equal weight; each condition gives tasks equal weight. It describes this selected workload, not a model ranking.\n\n";
    const summaries = gs.map(([, rs]) => summarize(rs));
    body += table(
      ["Resource", "Mean across conditions", "Conditions available"],
      [
        "combined_bytes",
        "harness_bytes",
        "inference_bytes",
        "temperature_c",
      ].map((k) => [
        k === "temperature_c" ? "Temperature C" : `${k} MiB`,
        (k === "temperature_c" ? num : mib)(
          avg(summaries.map((m) => m.resources[k].mean)),
        ),
        `${summaries.filter((m) => m.resources[k].mean !== null).length}/${summaries.length}`,
      ]),
    );
    body +=
      "### Model averages across tasks and variants\n\nEach selected variant/context condition receives equal weight. Use the condition tables to isolate configuration effects.\n\n";
    body += table(
      ["Model", "Conditions", "Average memory MiB", "Average temperature C"],
      models.map((model) => {
        const ms = gs
          .filter(([, rs]) => rs[0].model === model)
          .map(([, rs]) => summarize(rs));
        return [
          model,
          ms.length,
          mib(avg(ms.map((m) => m.resources.combined_bytes.mean))),
          num(avg(ms.map((m) => m.resources.temperature_c.mean))),
        ];
      }),
    );
    body +=
      "### Matched variant changes\n\nDifferences compare scored shared tasks within this study, model and context; execution mode is part of the variant intervention. Intervals resample tasks within categories; categories receive equal weight.\n\n";
    const comparisons: unknown[][] = [];
    for (const [, sameModel] of groups(rows, (r) =>
      JSON.stringify([r.model, r.context]),
    )) {
      const baseline = sameModel.filter(
        (r) => r.variant === (options.baseline ?? "autonomous"),
      );
      for (const [variant, other] of groups(sameModel, (r) => r.variant)) {
        if (!baseline.length || variant === (options.baseline ?? "autonomous"))
          continue;
        const c = compareTasks(baseline, other);
        comparisons.push([
          sameModel[0].model,
          sameModel[0].context,
          variant,
          c.shared,
          num(c.difference === null ? null : c.difference * 100),
          c.ci ? c.ci.map((x) => num(x * 100)).join(" to ") : "unavailable",
          c.gained.join(", ") || "none",
          c.lost.join(", ") || "none",
        ]);
      }
    }
    body += table(
      [
        "Model",
        "Context",
        `Variant vs ${esc(options.baseline ?? "autonomous")}`,
        "Shared tasks",
        "Success change pp",
        "95% interval pp",
        "Improved tasks",
        "Worsened tasks",
      ],
      comparisons,
    );
    for (const [, rs] of gs) {
      const m = summarize(rs),
        label = conditionLabel(rs[0]);
      cross.push([
        suite,
        device,
        s.id,
        label,
        `${m.successes}/${m.scored}`,
        `${m.completion.timed}/${m.successes}`,
        sec(m.completion.medianMs),
        sec(m.completion.p90Ms),
        sec(m.completion.p95Ms),
        sec(m.failureMedianMs),
        num(m.totalSecondsPerSuccess),
      ]);
      metrics.push({
        study: s.id,
        suite,
        device,
        model: rs[0].model,
        variant: rs[0].variant,
        context: rs[0].context,
        mode: rs[0].mode,
        ...m,
      });
      body += `### ${esc(label)}\n\n` + diagnostic(rs) + resources(rs);
      body += table(
        ["Timing component", "Task-balanced mean s", "Attempts with value"],
        Object.entries(m.components).map(([k, v]) => [
          k,
          sec(v.meanMs),
          `${v.available}/${m.observed}`,
        ]),
      );
      body += table(
        [
          "Inference component",
          "Task-balanced mean",
          "Complete paired timings",
        ],
        [
          [
            "Prefill, s",
            sec(m.inferenceParts.prefillMs),
            `${m.inferenceParts.attempts}/${m.observed}`,
          ],
          [
            "Decode, s",
            sec(m.inferenceParts.decodeMs),
            `${m.inferenceParts.attempts}/${m.observed}`,
          ],
          [
            "HTTP residual, s",
            sec(m.inferenceParts.residualMs),
            `${m.inferenceParts.attempts}/${m.observed}`,
          ],
          [
            "Inference share of wall time",
            pct(m.inferenceParts.inferenceWallShare),
            `${m.inferenceParts.attempts}/${m.observed}`,
          ],
        ],
      );
      body += table(
        ["Additional measurement", "Mean", "Attempts available"],
        Object.entries(m.telemetry).map(([k, t]) => [
          k,
          num(t.mean),
          `${t.available}/${m.observed}`,
        ]),
      );
      body += table(
        ["Tool metric", "Mean"],
        [
          ["Valid tool calls / invocations", pct(m.validCallRate)],
          ["Attempted calls / expected calls", num(m.callsPerExpected)],
        ],
      );
      body +=
        "HTTP includes prefill and decode. Do not add those inference timings to HTTP. Residual HTTP time can include transport and server work; it is not a pure network measurement.\n\n";
      body += table(
        ["Inference / agent metric", "Task-balanced mean"],
        [
          ["Prefill tokens/s (uncached)", num(m.prefillTokensS)],
          ["Decode tokens/s", num(m.decodeTokensS)],
          ["Prompt cache fraction", pct(m.cacheFraction)],
          ["Prompt tokens", num(m.promptTokens)],
          ["Generated tokens", num(m.generatedTokens)],
          ["Model calls", num(m.modelCalls)],
          ["Tool calls", num(m.toolCalls)],
          ["Argument errors", num(m.argumentErrors)],
          ["Repairs", num(m.repairs)],
          ["Milestone score", num(m.milestone)],
          ["CPU seconds", num(m.cpuSeconds)],
          [
            "Repeated / mixed-outcome tasks",
            `${m.repeatedTasks} / ${m.mixedTasks}`,
          ],
          ["Memory-limit events", m.memoryExceeded],
        ],
      );
      body += table(
        [
          "Energy source",
          "Available / observed attempts",
          "Scope",
          "Total J",
          "Total J per success",
        ],
        [
          [
            "Measured",
            `${m.measuredEnergy.available}/${m.attempts}`,
            m.measuredEnergy.scope.join("; "),
            num(m.measuredEnergy.totalJ),
            num(m.measuredEnergy.perSuccessJ),
          ],
          [
            "Modeled (not measured)",
            `${m.modeledEnergy.available}/${m.attempts}`,
            m.modeledEnergy.scope.join("; "),
            num(m.modeledEnergy.totalJ),
            num(m.modeledEnergy.perSuccessJ),
          ],
        ],
      );
      body += "#### Tasks\n\n";
      for (const [task, ts] of groups(rs, (r) => r.case_id)) {
        const t = summarize(ts),
          filename = `task-${taskRows.length + 1}.md`;
        await writeFile(join(out, "tasks", filename), taskDetails(s, ts));
        body += `- [${esc(task)}](tasks/${filename}): ${t.successes}/${t.scored} successes; completion median ${sec(t.completion.medianMs)} s; average memory ${mib(t.resources.combined_bytes.mean)} MiB; average temperature ${num(t.resources.temperature_c.mean)} C.\n`;
        taskRows.push({
          study: s.id,
          suite,
          device,
          model: ts[0].model,
          variant: ts[0].variant,
          context: ts[0].context,
          mode: ts[0].mode,
          task,
          category: ts[0].category,
          attempts: t.attempts,
          successes: t.successes,
          scored: t.scored,
          completion_median_ms: t.completion.medianMs,
          memory_mean_bytes: t.resources.combined_bytes.mean,
          memory_mean_peak_bytes: t.resources.combined_bytes.meanPeak,
          temperature_mean_c: t.resources.temperature_c.mean,
          temperature_mean_peak_c: t.resources.temperature_c.meanPeak,
        });
      }
      body += "\n";
    }
    body += "### Figures\n\n";
    for (const [name, svg] of plots(s, rows, `study-${serial}`)) {
      await writeFile(join(out, "plots", name), svg);
      await writeFile(
        join(out, "plots", name.replace(/svg$/, "pdf")),
        await pdf(svg),
      );
      written.push(name);
      body += `![${name}](plots/${name})\n\n[Vector PDF](plots/${name.replace(/svg$/, "pdf")})\n\n`;
    }
    for (const r of rows) {
      const flat: Row = {
        study: s.id,
        suite,
        device,
        id: r.id,
        task: r.case_id,
        model: r.model,
        variant: r.variant,
        context: r.context,
        mode: r.mode,
        outcome: r.outcome,
        wall_ms: r.wall_ms,
        failure_class: r.failure_class,
        reason: r.reason,
        ...r.components,
        prefill_ms: r.prefill_ms,
        decode_ms: r.decode_ms,
        prefill_tokens_s: r.prefill_tokens_s,
        decode_tokens_s: r.decode_tokens_s,
        model_calls: r.model_calls,
        tool_invocations: r.tool_invocations,
        duplicate_calls: r.duplicate_calls,
        parse_failures: r.parse_failures,
        prompt_tokens: r.prompt_tokens,
        generated_tokens: r.generated_tokens,
        cached_tokens: r.cached_tokens,
        cpu_time_ms: r.cpu_time_ms,
        available_min_bytes: r.available_min_bytes,
        minor_faults: r.minor_faults,
        major_faults: r.major_faults,
        throttled: r.throttled,
        energy_j: r.energy_j,
        power_modeled: r.power_modeled,
        power_scope: r.power_scope,
      };
      for (const [key, v] of Object.entries(r.resources))
        for (const [field, n] of Object.entries(v)) flat[`${key}_${field}`] = n;
      attemptRows.push(flat);
    }
    await writeFile(
      join(out, "studies", `study-${serial}.md`),
      "[Report overview](../report.md)\n\n" +
        body
          .replaceAll("](tasks/", "](../tasks/")
          .replaceAll("](plots/", "](../plots/"),
    );
    studyIndex.push(
      `## ${esc(suite)} on ${esc(device)}\n\n[Study details, architecture, task tables and figures](studies/study-${serial}.md)\n\n` +
        diagnostic(rows) +
        `![Timing breakdown](plots/study-${serial}-timing.svg)\n\n![Completion time](plots/study-${serial}-completion.svg)\n\n`,
    );
  }
  const intro = `# Edge agent bottleneck report\n\nThis report diagnoses task failures and execution cost. Conditions are experimental settings, not a best-model ranking.\n\nExtraction: ${esc(snapshot.started)} to ${esc(snapshot.finished)}. API pagination is not a transactional snapshot. Raw inputs are preserved in snapshot.json.\n\nFilters: ${esc(JSON.stringify({ model: options.model, variant: options.variant, category: options.category, task: options.task }))}.\n\n## Task completion across test suites\n\nCompletion quantiles include successful attempts only. Failure time is separate. Total seconds per success includes all known outcomes and requires complete timing coverage; it is unavailable when no task succeeds. p95 values with few successes are descriptive, not stable tail estimates. Suites have different task mixes and must not be ranked by duration alone.\n\n`;
  const methods = `## Measurement and interpretation\n\nTime-weighted means integrate adjacent valid samples with the trapezoid rule. Gaps over max(1 second, three configured sampling intervals) are excluded. A single sample can establish an observed peak but not a time average. Coverage is observed duration divided by task wall time; partial means are explicitly accompanied by coverage. First/last temperatures are observed endpoints, not guaranteed task-boundary readings.\n\nResource means average repeats within each task, then tasks equally. Mean peak and maximum peak are separate. Combined memory sums simultaneous readings, never independently observed peaks. Memory is sampled process RSS, not an exact allocation maximum or total device memory. Temperature describes the device sensor during execution; it is not an intrinsic property of a model. Different devices and sensors remain separate.\n\nLatest job attempts are selected before filtering measured phase. Pending, excluded and unknown outcomes do not enter success rates. Executed failures remain in resource summaries. Legacy zero-duration records are non-execution placeholders. No missing timing, memory, temperature or energy value is replaced by zero. Existing research snapshots often lack sample series, so averages remain unavailable even when stored peaks exist.\n\nDeadline curves use task-balanced scored outcomes. Scored successes with missing completion times are omitted from deadline denominators; timed-success coverage is reported in the overview. Missing completion times must not be interpreted as measured speed. Repair counts and repeated calls do not by themselves establish successful recovery or wasted work. True time to first token, memory bandwidth, and causal thermal throttling require additional instrumentation or controlled experiments. Stored throttle flags are evidence only after interpreting platform-specific current versus historical bits.\n\nArchitecture profiles describe publisher reference models. Recorded artifact hashes, quantization, templates, runtime versions, context, threads, and offload settings determine the actual deployment. Architecture explanations are hypotheses: vary one factor at a time, hold tasks fixed, and account for task order, starting temperature and cooling.\n\n## Method references\n\n- [BFCL multi-turn evaluation](https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html): outcome and execution checks.\n- [AgentBoard](https://arxiv.org/abs/2401.13178): partial progress and valid actions.\n- [Tau-bench](https://arxiv.org/abs/2406.12045): reliability across repeated trials; this report does not infer pass^k from sparse deterministic repeats.\n- [AI Agents That Matter](https://arxiv.org/abs/2407.01502): evaluate correctness alongside cost.\n- [MLPerf Tiny](https://mlcommons.org/benchmarks/inference-tiny/): quality, latency and measured energy.\n- [MLPerf Client](https://mlcommons.org/benchmarks/client/): task duration and inference responsiveness.\n`;
  await writeFile(
    join(out, "report.md"),
    intro +
      table(
        [
          "Suite",
          "Device",
          "Study",
          "Model / variant / context / mode",
          "Success / scored",
          "Timed / successes",
          "Completion p50 s",
          "p90 s",
          "p95 s",
          "Failure p50 s",
          "Total s / success",
        ],
        cross,
      ) +
      studyIndex.join("\n") +
      methods,
  );
  await writeFile(
    join(out, "metrics.json"),
    JSON.stringify(
      { version: 1, conditions: metrics, tasks: taskRows },
      null,
      2,
    ),
  );
  await writeFile(join(out, "attempts.csv"), csv(attemptRows));
  await writeFile(join(out, "tasks.csv"), csv(taskRows));
  await writeFile(join(out, "snapshot.json"), JSON.stringify(snapshot));
  return {
    report: join(out, "report.md"),
    plots: written,
    attempts: attemptRows.length,
    tasks: taskRows.length,
  };
}
