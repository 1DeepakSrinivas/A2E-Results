import { relations } from "./explore";
import { healthSection, runHealth } from "./health";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Client } from "../client";
import { compareTasks } from "../research/metrics";
import type { Row } from "../util";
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
import { plots, type VariantChange } from "./plots";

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
function flatten(row: Row, prefix = ""): Row {
  return Object.fromEntries(
    Object.entries(row).flatMap(([key, value]) => {
      const name = `${prefix}${key}`;
      if (value && typeof value === "object" && !Array.isArray(value))
        return Object.entries(flatten(value, `${name}_`));
      return [[name, Array.isArray(value) ? JSON.stringify(value) : value]];
    }),
  );
}

// Reading order and the question each figure answers
const FIGURES: [string, string][] = [
  ["-performance.svg", "Compare rows inside a model to see what a harness setup changes, and the same row across models to compare architectures. A condition with no completed model call is one marked line."],
  ["-variant-changes.svg", "Pass-rate change of each setup against the baseline on the tasks both ran."],
  ["-completion.svg", "Median time of passed and failed attempts. Failures that hit the call timeout sit at the timeout value."],
  ["-speed.svg", "Token rates are where architectures differ most on a small device. The third panel shows how much prompt a setup makes the model read."],
  ["-outcomes.svg", "How each condition's attempts ended. A limit is counted apart from a wrong result."],
  ["-hardware.svg", "Averages per model and setup. The black mark is the highest sample and the dashed line is the device's physical memory."],
  ["-timeline.svg", "Temperature and memory samples through each attempt."],
  ["-constraints.svg", "Each attempt's CPU use against its page faults, and its reply speed against its temperature."],
  ["-attempts.svg", "The raw attempts behind the medians above."],
  ["-scaling.svg", "Whether time grows in proportion to tokens, and at what rate for each model."],
  ["-prompt-size.svg", "How much each extra tool adds to the prompt for each model's template."],
  ["-tools.svg", "Which tools were called and what happened to the calls."],
];
// Figures shown under secondary measures
const SECONDARY = ["-timeline.svg", "-constraints.svg"];
function figurePriority(name: string): number {
  const i = FIGURES.findIndex(([suffix]) => name.endsWith(suffix));
  return i < 0 ? FIGURES.length : i;
}
function figureCaption(name: string): string {
  return FIGURES.find(([suffix]) => name.endsWith(suffix))?.[1] ?? "";
}

function failureClass(r: Attempt): string {
  return r.failure_class || r.reason || r.status || "unclassified";
}

function outcomeReason(r: Attempt): string {
  if (r.reason === "cache_reset_failed") return "Inference cache reset failed";
  if (
    typeof r.reason === "string" &&
    /\btimed out\b|\btimeout\b/i.test(r.reason)
  )
    return "Timed out";
  return r.reason || failureClass(r);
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
  const metrics: Row[] = [],
    attemptRows: Row[] = [],
    taskRows: Row[] = [];
  const categoryRows: Row[] = [],
    variantRows: Row[] = [],
    written: string[] = [];
  const overview: string[] = [],
    resourceRows: Row[] = [];
  await mkdir(join(out, "studies"), { recursive: true });
  for (const [index, { s, rows }] of all.entries()) {
    const serial = index + 1;
    const suite = s.definition.suite?.name ?? "Unknown suite";
    const device = s.definition.device ?? "Unknown device";
    const scope = { study: s.id, suite, device };
    const total = summarize(rows);
    const gs = groups(rows, condition);
    const summaryRows: unknown[][] = [];
    const outcomeReasons: unknown[][] = [];
    const categories = groups(rows, (r) => r.category || "uncategorized");
    const categorySummary: unknown[][] = [];
    const changes: VariantChange[] = [];
    const baselineName = options.baseline ?? "autonomous";
    for (const [, sameModel] of groups(rows, (r) =>
      JSON.stringify([r.model, r.context]),
    )) {
      const baseline = sameModel.filter((r) => r.variant === baselineName);
      if (!baseline.length) continue;
      for (const [variant, other] of groups(sameModel, (r) => r.variant)) {
        if (variant === baselineName) continue;
        const change = {
          model: other[0].model,
          context: other[0].context,
          variant,
          baseline: baselineName,
          ...compareTasks(baseline, other),
        };
        changes.push(change);
        variantRows.push({ ...scope, ...change });
      }
    }
    for (const [, rs] of gs) {
      const m = summarize(rs);
      const { model, variant, context, mode } = rs[0];
      const settings = { ...scope, model, variant, context, mode };
      metrics.push({ ...settings, ...m });
      summaryRows.push([
        conditionLabel(rs[0]),
        `${m.successes} / ${m.failures} / ${m.excluded}`,
        m.pending + m.unknown ? `${m.pending} / ${m.unknown}` : "—",
        m.successes === 0 ? "No passes" : sec(m.completion.medianMs),
        m.failures === 0 ? "No failures" : sec(m.failureMedianMs),
        mib(m.resources.combined_bytes.mean),
        mib(m.resources.combined_bytes.maxPeak),
        m.totalSecondsPerSuccess === null ? "n/a" : m.totalSecondsPerSuccess.toFixed(2),
      ]);
      const unsuccessful = rs.filter(
        (r) => r.outcome === "failed" || r.outcome === "excluded",
      );
      for (const [, matching] of groups(unsuccessful, (r) =>
        JSON.stringify([r.outcome, outcomeReason(r)]),
      )) {
        const r = matching[0];
        outcomeReasons.push([
          conditionLabel(r),
          r.outcome === "excluded" ? "Excluded" : "Failed",
          outcomeReason(r),
          matching.length,
        ]);
      }
      for (const [category, cs] of groups(
        rs,
        (r) => r.category || "uncategorized",
      ))
        categoryRows.push({ ...settings, category, ...summarize(cs) });
      for (const [task, ts] of groups(rs, (r) => r.case_id)) {
        const t = summarize(ts);
        taskRows.push({
          ...settings,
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
          ...flatten(t),
        });
      }
    }
    for (const [model, selected] of [
      ["", gs],
      ...groups(gs, ([, rs]) => rs[0].model),
    ] as const) {
      if (!selected.length) continue;
      const summaries = selected.map(([, rs]) => summarize(rs));
      for (const [resource, unit] of [
        ["combined_bytes", "bytes"],
        ["harness_bytes", "bytes"],
        ["inference_bytes", "bytes"],
        ["temperature_c", "celsius"],
      ]) {
        const values = summaries.map((m) => m.resources[resource]);
        resourceRows.push({
          ...scope,
          scope: model ? "model" : "suite",
          model: model || null,
          resource,
          unit,
          conditions: values.length,
          conditions_with_mean: values.filter((v) => v.mean !== null).length,
          mean: avg(values.map((v) => v.mean)),
          mean_peak: avg(values.map((v) => v.meanPeak)),
        });
      }
    }
    for (const [category, cs] of categories) {
      const m = summarize(cs);
      const topFailure = groups(
        cs.filter((r) => r.outcome === "failed"),
        failureClass,
      ).sort((a, b) => b[1].length - a[1].length)[0];
      categorySummary.push([
        category,
        m.tasks,
        `${m.successes}/${m.scored}`,
        sec(m.completion.medianMs),
        topFailure
          ? `${topFailure[0]} (${topFailure[1].length})`
          : "None recorded",
      ]);
    }
    const title = `${esc(suite)} on ${esc(device)}`;
    const failures = groups(
      rows.filter((r) => r.outcome === "failed"),
      failureClass,
    ).sort((a, b) => b[1].length - a[1].length);
    const summary = summaryRows.length
      ? table(
          [
            "Model / variant / context",
            "Passed / failed / excluded",
            "Pending / unknown",
            "Median completion (s)",
            "Median failed attempt (s)",
            "Avg. memory (MiB)",
            "Peak memory (MiB)",
            "Seconds per success",
          ],
          summaryRows,
        )
      : "No measured attempts match this selection.\n\n";
    const flagged = runHealth(s, rows).length;
    overview.push(
      `## ${title}\n\n${summary}${flagged ? `**${flagged} run condition${flagged > 1 ? "s" : ""} to check before reading these numbers.** See the study details.\n\n` : ""}[Study details and figures](studies/study-${serial}.md)\n\n`,
    );
    let body = `[Report overview](../report.md)\n\n# ${title}\n\n${summary}`;
    body += `${total.attempts} measured attempts, ${total.pending} pending and ${total.excluded} excluded. Study ID: \`${esc(s.id)}\`.\n\n`;
    if (total.provisional)
      body += `${total.provisional} judged attempt${total.provisional > 1 ? "s use" : " uses"} a verdict from a judge that has not passed calibration, so ${total.provisional > 1 ? "those verdicts are" : "that verdict is"} provisional.\n\n`;
    const health = runHealth(s, rows);
    body += healthSection(health);
    if (failures.length)
      body +=
        "## Most frequent failures\n\n" +
        table(
          ["Failure", "Attempts", "Median time spent (s)"],
          failures
            .slice(0, 5)
            .map(([reason, rs]) => [
              reason,
              rs.length,
              sec(summarize(rs).failureMedianMs),
            ]),
        );
    if (outcomeReasons.length)
      body +=
        "## Failed and excluded attempts by model\n\n" +
        table(
          ["Model / variant / context", "Outcome", "Reason", "Attempts"],
          outcomeReasons,
        );
    if (categorySummary.length)
      body +=
        "## Task categories\n\n" +
        table(
          [
            "Category",
            "Tasks",
            "Passed / scored",
            "Median completion (s)",
            "Most frequent failure",
          ],
          categorySummary,
        );
    // Secondary measures go after the main results
    let appendix = "";
    const related = relations(s, rows);
    if (related.length)
      appendix +=
        "### Relations in the attempt data\n\n" +
        table(["Measures", "Attempts from", "Spearman rank correlation", "Attempts"], related) +
        "Rank correlation runs from -1 to 1 and only says whether two measures rise and fall together across attempts. It does not show cause, and a value from few attempts is unstable. Pairs with fewer than five attempts are left out.\n\n";
    const figures = plots(s, rows, `study-${serial}`, changes);
    figures.sort(([a], [b]) => figurePriority(a) - figurePriority(b));
    const taskFigures: string[] = [];
    if (figures.length) body += "## Figures\n\n";
    for (const [name, svg] of figures) {
      await writeFile(join(out, "plots", name), svg);
      written.push(name);
      if (name.includes("-tasks-")) taskFigures.push(name);
      else {
        const caption = figureCaption(name);
        const text = `![${name}](../plots/${name})\n\n${caption ? `${caption}\n\n` : ""}`;
        if (SECONDARY.some((suffix) => name.endsWith(suffix))) appendix += text;
        else body += text;
      }
    }
    if (taskFigures.length) {
      body += "## Individual tasks\n\n";
      for (const name of taskFigures)
        body += `- [${name
          .replace(/^study-\d+-tasks-/, "")
          .replace(/\.svg$/, "")
          .replaceAll("-", " ")}](../plots/${name})\n`;
      body += "\n";
    }
    body += appendix ? `## Secondary measures\n\nTemperature, paging and their correlations describe the run, not the preregistered results.\n\n${appendix}` : "";
    body += "### Model architecture\n\n";
    for (const model of new Set(rows.map((r) => r.model))) {
      const a = architecture(model, s.definition);
      body += `- **${esc(model)}**. ${a.profile ? `${esc(a.profile.architecture)} ${esc(a.profile.implications)} [Publisher model card](${a.profile.source}).` : "Architecture details are unavailable."}\n`;
    }
    body +=
      "\n[Task data](../tasks.csv) · [Attempt data](../attempts.csv) · [Category data](../categories.csv) · [Variant comparisons](../variants.csv) · [Model and resource metrics](../conditions.csv)\n";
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
    await writeFile(join(out, "studies", `study-${serial}.md`), body);
  }
  const intro = `# Edge agent bottleneck report\n\n${overview.join("\n")}Completion is the median among timed successes. Failed and excluded attempts remain visible in the outcome counts. Excluded attempts include infrastructure failures and interruptions. See study details for reasons by model. Memory combines harness and inference processes. Temperature is the measured device reading.\n\n`;
  const exports = `## Download the data\n\n[Conditions](conditions.csv) · [Categories](categories.csv) · [Tasks](tasks.csv) · [Attempts](attempts.csv) · [Variant comparisons](variants.csv) · [Tool calls](tool-calls.csv) · [Checks](checks.csv) · [Turns](turns.csv) · [Samples](samples.csv) · [Model configuration](models.csv) · [Model and suite resource averages](resources.csv) · [Replay snapshot](snapshot.json)\n\n`;
  await writeFile(join(out, "report.md"), intro + exports);
  await Promise.all([
    writeFile(join(out, "resources.csv"), csv(resourceRows)),
    writeFile(
      join(out, "conditions.csv"),
      csv(metrics.map((row) => flatten(row))),
    ),
    writeFile(
      join(out, "categories.csv"),
      csv(categoryRows.map((row) => flatten(row))),
    ),
    writeFile(
      join(out, "variants.csv"),
      csv(variantRows.map((row) => flatten(row))),
    ),
    writeFile(
      join(out, "models.csv"),
      csv(
        all.flatMap(({ s, rows }) =>
          [...new Set(rows.map((r) => r.model))].map((model) =>
            flatten({ study: s.id, ...architecture(model, s.definition) }),
          ),
        ),
      ),
    ),
    ...(
      [
        ["tool-calls", "calls"],
        ["checks", "checks"],
        ["turns", "turns"],
        ["samples", "samples"],
      ] as const
    ).map(([file, field]) =>
      writeFile(
        join(out, `${file}.csv`),
        csv(
          all.flatMap(({ s, rows }) => {
            const ids = new Set(rows.map((r) => r.id));
            return (s[field] ?? [])
              .filter((r) => ids.has(r.run_id))
              .map((r) => flatten({ study: s.id, ...r }));
          }),
        ),
      ),
    ),
  ]);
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
