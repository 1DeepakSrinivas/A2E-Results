import { column, isExcluded, isOne, mean, percentile, sum, type Row } from "../util";
import { groupRows, rowLabel, type Group, type Report } from "./model";
import { compare, overall, summary as summarize } from "../summary";
import { CATEGORIES, categoryCounts, failureTotals } from "./plots";

const NA = "n/a";
const MB = 1_048_576;

const cell = (v: number | null | undefined, digits: number) =>
  v === null || v === undefined ? NA : v.toFixed(digits);
const percent = (v: number | null) => (v === null ? NA : `${(v * 100).toFixed(1)}%`);
const escape = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");
const text = (v: unknown) => (typeof v === "string" ? v : NA);

function table(headers: string[], rows: string[][]): string {
  const lines = [`| ${headers.join(" | ")} |`, `|${headers.map(() => "---").join("|")}|`];
  for (const r of rows) lines.push(`| ${r.map(escape).join(" | ")} |`);
  return `${lines.join("\n")}\n\n`;
}

function plot(written: string[], name: string, alt: string): string {
  return written.includes(name) ? `![${alt}](plots/${name})\n\n` : "";
}

const label = (r: Report, g: Group) => rowLabel(r, g);

function header(r: Report): string {
  const d = r.definition;
  const binary = text(d.binary_sha256);
  let out = `# Study report ${r.study.slice(0, 12)}\n\n`;
  out += `Created ${r.createdAt}. Measured attempts in this report: ${r.rows.length}.\n\n`;
  out += table(["Field", "Value"], [
    ["Suite", text(d.suite?.name)],
    ["Split", text(d.suite?.split)],
    ["Device", text(d.device)],
    ["Kernel", text(d.kernel)],
    ["Architecture", text(d.arch)],
    ["Total memory", `${cell(typeof d.total_memory_bytes === "number" ? d.total_memory_bytes / MB : null, 0)} MB`],
    ["Memory limit", `${cell(r.memoryLimitMb, 0)} MB`],
    ["llama.cpp commit", text(d.runtime?.llama_commit)],
    ["Runtime version", text(d.runtime_version)],
    ["Binary SHA-256", binary.slice(0, 16)],
    ["Study id", r.study],
  ]);
  const latest = new Map<string, Row>();
  for (const l of r.loads) latest.set(`${l.model}\u0000${l.context}`, l);
  const models: string[][] = [];
  for (const m of r.models) {
    const loads = [...latest.values()].filter((l) => l.model === m).sort((a, b) => a.context - b.context);
    const sha = text(d.artifacts?.[m]?.sha256).slice(0, 16);
    if (!loads.length) models.push([m, NA, sha, NA, NA, NA]);
    for (const l of loads) {
      const failed = typeof l.error === "string" && l.error !== "";
      const peak = typeof l.peak_bytes === "number" && l.peak_bytes > 0 ? l.peak_bytes / MB : null;
      models.push([
        m,
        String(l.context),
        sha,
        failed ? "failed" : cell(typeof l.load_ms === "number" ? l.load_ms / 1000 : null, 1),
        cell(peak, 0),
        failed ? l.error : NA,
      ]);
    }
  }
  return out + table(["Model", "Context", "SHA-256", "Load seconds", "Load peak MB", "Load error"], models);
}

function headline(r: Report, written: string[]): string {
  let out = "## Headline\n\n";
  out += "Success is the share of scored attempts that passed every check. Attempts waiting for a judge are counted as pending, and attempts that failed because of the harness or host (infrastructure failures, interrupted runs) are counted as excluded. Both are left out of the rate. The interval is a bootstrap over tasks, so repeats of one task count once.\n\n";
  const rows = r.groups.map((g) => {
    const wall = column(groupRows(g, r.rows), "wall_ms");
    const median = percentile(wall, 0.5);
    return [
      g.model, g.variant, String(g.context), String(g.idx.length), String(g.scored), String(g.pending), String(g.excluded),
      g.rate === null && g.excluded > 0 ? "no valid attempts" : percent(g.rate),
      g.ci ? `${(g.ci[0] * 100).toFixed(1)}% to ${(g.ci[1] * 100).toFixed(1)}%` : NA,
      cell(g.scored === 0 || median === null ? null : median / 1000, 2),
    ];
  });
  out += table(
    ["Model", "Variant", "Context", "Attempts", "Scored", "Pending", "Excluded", "Success", "95% interval", "Median wall s"],
    rows,
  );
  out += macro(r);
  return out + plot(written, "success_by_model.svg", "Success rate by model and variant");
}

function macro(r: Report): string {
  const rows = overall(summarize(r.rows).groups).filter((o) => o.pooled_success !== null);
  if (!rows.length) return "";
  return "Macro success is the unweighted mean of the success rate of each category, so categories with few tasks count as much as large ones. Pooled success counts every scored attempt once.\n\n" +
    table(
      ["Model", "Variant", "Context", "Categories", "Macro success", "Pooled success"],
      rows.map((o) => [o.model, o.variant, String(o.context), String(o.categories), percent(o.macro_success), percent(o.pooled_success)]),
    ) + partialCredit(rows);
}

function partialCredit(rows: ReturnType<typeof overall>): string {
  if (!rows.some((o) => o.milestone_score !== null)) return "";
  return "Milestone score is the mean share of checks passed per scored attempt, so an attempt that did part of the work earns partial credit. Calling a forbidden tool or exceeding the call limit sets an attempt to zero. Abstention is the share of scored irrelevance and missing-parameter attempts where the model made no call. Calls per expected call is the attempted calls, including failed ones, divided by the calls the case expects.\n\n" +
    table(
      ["Model", "Variant", "Context", "Milestone score", "Abstention", "Calls per expected call"],
      rows.map((o) => [
        o.model, o.variant, String(o.context), percent(o.milestone_score), percent(o.abstention_rate), cell(o.attempted_per_expected, 2),
      ]),
    );
}

function comparison(r: Report): string {
  const rows = compare(r.rows);
  if (!rows.length) return "";
  let out = "## Variant comparison\n\n";
  out += "Each variant is compared with the baseline on the tasks both ran. The difference is the mean change in per-task success, and the interval is a paired bootstrap over tasks. Decoding uses temperature 0, so repeats of one task are not independent and add no information. Lost tasks passed in the baseline and failed in the variant; gained tasks did the opposite.\n\n";
  const list = (xs: string[]) => (xs.length ? xs.join(", ") : "none");
  out += table(
    ["Model", "Context", "Baseline", "Variant", "Tasks", "Difference", "95% paired interval", "Lost", "Gained"],
    rows.map((c) => [
      c.model, String(c.context), c.baseline, c.variant, String(c.tasks),
      c.difference === null ? NA : `${c.difference >= 0 ? "+" : ""}${(c.difference * 100).toFixed(1)} points`,
      c.paired_bootstrap_95 ? `${(c.paired_bootstrap_95[0] * 100).toFixed(1)} to ${(c.paired_bootstrap_95[1] * 100).toFixed(1)} points` : NA,
      list(c.lost), list(c.gained),
    ]),
  );
  return out;
}

function categories(r: Report, written: string[]): string {
  let out = "## Success by category\n\n";
  const counts = categoryCounts(r);
  const waiting = new Map<string, number>();
  r.groups.forEach((g, gi) => {
    for (const row of groupRows(g, r.rows)) {
      if (!isOne(row.pending)) continue;
      const key = `${row.category ?? ""}\u0000${gi}`;
      waiting.set(key, (waiting.get(key) ?? 0) + 1);
    }
  });
  const known = (key: string) => counts.has(key) || waiting.has(key);
  const present = CATEGORIES.filter((c) => r.groups.some((_, gi) => known(`${c}\u0000${gi}`)));
  if (!present.length) out += "No attempts.\n\n";
  else {
    out += "Each cell is passes over scored attempts. Attempts still waiting for a final judge verdict are listed as pending.\n\n";
    const rows = present.map((c) => [
      c,
      ...r.groups.map((_, gi) => {
        const key = `${c}\u0000${gi}`;
        const n = counts.get(key);
        const pending = waiting.get(key) ?? 0;
        const rate = n && n[1] > 0 ? `${n[0]}/${n[1]}` : NA;
        return pending ? `${rate} (${pending} pending)` : rate;
      }),
    ]);
    out += table(["Category", ...r.groups.map((g) => label(r, g))], rows);
  }
  return out + plot(written, "category_heatmap.svg", "Success rate by category");
}

function excludedTable(r: Report): string {
  if (!r.rows.some(isExcluded)) return "";
  const detail = new Map<string, number>();
  for (const row of r.rows.filter(isExcluded)) {
    const key = `${text(row.failure_class)}\u0000${text(row.reason)}`;
    detail.set(key, (detail.get(key) ?? 0) + 1);
  }
  return "Excluded attempts are not counted as failures. They say nothing about the model.\n\n" +
    table(["Class", "Reason", "Attempts"], [...detail].sort().map(([k, n]) => [...k.split("\u0000"), String(n)]));
}

function failures(r: Report, written: string[]): string {
  const out = "## Failure classes\n\n" + excludedTable(r);
  const totals = failureTotals(r.rows);
  if (!totals.size) return `${out}${r.rows.some(isExcluded) ? "No scored attempt failed." : "No failed attempts."}\n\n`;
  const classes = [...totals.keys()].sort();
  const rows = r.groups.map((g) => [
    label(r, g),
    ...classes.map((c) => String(groupRows(g, r.rows).filter((x) => x.failure_class === c).length)),
  ]);
  return out + table(["Condition", ...classes], rows) + plot(written, "failure_classes.svg", "Failure classes per condition");
}

function latency(r: Report, written: string[]): string {
  let out = "## Latency\n\n";
  out += "Times are per attempt. Tokens per second is generated tokens over decode time. Harness share is the part of wall time spent outside the model, the tools, and parsing.\n\n";
  const rows = r.groups.map((g) => {
    const x = groupRows(g, r.rows);
    const wall = column(x, "wall_ms");
    const [p50, p95] = [percentile(wall, 0.5), percentile(wall, 0.95)];
    const tokens = sum(column(x, "generated_tokens"));
    const decode = sum(column(x, "decode_ms"));
    const other = sum(column(x, "harness_other_ms"));
    const total = sum(wall);
    return [
      label(r, g),
      cell(p50 === null ? null : p50 / 1000, 2),
      cell(p95 === null ? null : p95 / 1000, 2),
      cell(mean(column(x, "prefill_ms")), 0),
      cell(mean(column(x, "decode_ms")), 0),
      cell(mean(column(x, "tokenize_ms")), 0),
      tokens !== null && decode !== null && decode > 0 ? cell(tokens / (decode / 1000), 1) : NA,
      percent(other !== null && total !== null && total > 0 ? other / total : null),
    ];
  });
  out += table(
    ["Condition", "Median s", "p95 s", "Prefill ms", "Decode ms", "Tokenize ms", "Tokens per s", "Harness share"],
    rows,
  );
  return out + plot(written, "latency.svg", "Median and p95 wall time");
}

function calls(r: Report, written: string[]): string {
  let out = "## Calls and tokens\n\nMeans per attempt.\n\n";
  const rows = r.groups.map((g) => {
    const x = groupRows(g, r.rows);
    const m = (k: string, d: number) => cell(mean(column(x, k)), d);
    return [
      label(r, g), m("model_calls", 1), m("tool_invocations", 1), m("valid_tool_calls", 1),
      m("argument_errors", 2), m("repairs", 2), m("prompt_tokens", 0), m("generated_tokens", 0), m("cached_tokens", 0),
    ];
  });
  out += table(
    ["Condition", "Model calls", "Tool calls", "Valid calls", "Argument errors", "Repairs", "Prompt tokens", "Generated tokens", "Cached tokens"],
    rows,
  );
  return out + plot(written, "tokens_vs_wall.svg", "Generated tokens against wall time");
}

function memory(r: Report, written: string[]): string {
  let out = "## Memory\n\nPeak is the highest combined harness and inference resident memory in any sample. Available minimum is the lowest system memory seen.\n\n";
  const rows = r.groups.map((g) => {
    const x = groupRows(g, r.rows);
    const peaks = column(x, "combined_peak_bytes").filter((b) => b > 0);
    const available = column(x, "available_min_bytes").filter((b) => b > 0);
    const exceeded = column(x, "memory_exceeded");
    return [
      label(r, g),
      cell(peaks.length ? Math.max(...peaks) / MB : null, 0),
      cell(r.memoryLimitMb, 0),
      cell(available.length ? Math.min(...available) / MB : null, 0),
      exceeded.length ? (sum(exceeded) ?? 0).toFixed(0) : NA,
    ];
  });
  out += table(["Condition", "Peak MB", "Limit MB", "Available min MB", "Attempts over limit"], rows);
  return out + plot(written, "memory.svg", "Peak memory against the limit");
}

function thermal(r: Report, written: string[]): string {
  let out = "## Temperature and energy\n\n"
    + "Modeled energy is an estimate. Compare energy only within the same power scope. Coverage shows how many attempts reported each reading. "
    + "Per-success costs include available readings from failed attempts and require a reading for every success in the row.\n\n";
  const rows = r.groups.flatMap((g) => {
    const byScope = new Map<string | null, Row[]>();
    for (const row of groupRows(g, r.rows)) {
      const scope = typeof row.power_scope === "string" && row.power_scope ? row.power_scope : null;
      const group = byScope.get(scope) ?? [];
      group.push(row);
      byScope.set(scope, group);
    }
    return [...byScope].map(([scope, attempts]) => {
      const successes = attempts.filter((row) => isOne(row.passed) && !isOne(row.pending) && !isExcluded(row));
      const temps = column(attempts, "peak_temperature_c");
      const reported = attempts.filter((row) => typeof row.throttled === "string");
      const throttled = reported.filter((row) => row.throttled !== "" && row.throttled !== "0x0").length;
      const energy = column(attempts, "energy_j");
      const cpuMs = column(attempts, "cpu_time_ms");
      const perSuccess = (values: number[], field: string) => {
        const total = sum(values);
        return total !== null && successes.length && column(successes, field).length === successes.length
          ? total / successes.length
          : null;
      };
      const cpuMsPerSuccess = perSuccess(cpuMs, "cpu_time_ms");
      return [
        label(r, g),
        cell(temps.length ? Math.max(...temps) : null, 1),
        reported.length ? String(throttled) : NA,
        cell(mean(energy), 1),
        cell(perSuccess(energy, "energy_j"), 1),
        cell(cpuMsPerSuccess === null ? null : cpuMsPerSuccess / 1000, 2),
        `${energy.length}/${attempts.length}`,
        `${cpuMs.length}/${attempts.length}`,
        scope ?? NA,
      ];
    });
  });
  out += table(
    ["Condition", "Peak °C", "Throttled attempts", "Mean energy J per attempt", "Joules per success", "CPU s per success",
      "Energy reported", "CPU time reported", "Power scope"],
    rows,
  );
  if (r.timeline && written.includes("resource_timeline.svg")) {
    out += `![Resources over run ${r.timeline.runId}](plots/resource_timeline.svg)\n\n`;
  }
  return out;
}

function judgeRow(label_: string, j: Row | null): string[] {
  return [
    label_,
    j ? String(j.calls) : NA,
    j ? String(j.ok) : NA,
    cell(j?.prompt_tokens, 0),
    cell(j?.completion_tokens, 0),
    cell(j?.cost, 4),
    cell(j?.mean_wall_ms, 0),
  ];
}

function judge(r: Report): string {
  const judged = r.rows.filter((x) => x.verdict != null).length;
  const pending = r.rows.filter((x) => isOne(x.pending)).length;
  if (judged === 0 && pending === 0) return "";
  let out = "## Judge scores\n\n";
  const calibration = r.calibration === true ? "passed" : r.calibration === false ? "not passed, so verdicts are provisional" : NA;
  out += `Calibration: ${calibration}. Attempts pending a final verdict: ${pending}.\n\n`;
  const verdicts = new Map<string, number>();
  for (const row of r.rows) if (typeof row.verdict === "string") verdicts.set(row.verdict, (verdicts.get(row.verdict) ?? 0) + 1);
  if (verdicts.size) out += table(["Verdict", "Attempts"], [...verdicts].sort().map(([v, n]) => [v, String(n)]));
  else out += "No attempt has a judge verdict yet.\n\n";
  out += table(
    ["Purpose", "Judge calls", "Valid", "Prompt tokens", "Completion tokens", "Cost", "Mean wall ms"],
    [judgeRow("this study", r.judgeCalls), judgeRow("calibration (all studies)", r.calibrationCalls)],
  );
  return out;
}

function appendix(r: Report): string {
  let out = "## Failed attempts\n\n";
  if (!r.failed.length) return `${out}No failed attempts.\n`;
  const total = r.rows.filter((x) => !isOne(x.passed) && !isOne(x.pending) && !isExcluded(x)).length;
  out += `Showing ${r.failed.length} of ${total} failed attempts.\n\n`;
  const orNa = (s: string) => (s ? s : NA);
  for (const f of r.failed) {
    out += `### Run ${f.id}: ${f.caseId} (${f.model} · ${f.variant})\n\n`;
    out += `- Status: ${f.status}. Class: ${orNa(f.class)}. Reason: ${orNa(f.reason)}.\n`;
    out += `- Failed checks: ${f.checks.length ? f.checks.join("; ") : NA}\n`;
    out += `- Tool calls: ${f.calls.length ? f.calls.join(", ") : "none"}\n\n`;
  }
  return out;
}

export function render(r: Report, written: string[]): string {
  return [
    header(r), headline(r, written), comparison(r), categories(r, written), failures(r, written), latency(r, written),
    calls(r, written), memory(r, written), thermal(r, written), judge(r), appendix(r),
  ].join("");
}
