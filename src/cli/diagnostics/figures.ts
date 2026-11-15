// Figures that explain outcomes, drawn from the stored attempt, turn, call and check rows.
import { Svg, INK, INK2, GRID, SURFACE, nice, axis, compact, textWidth, ramp, onRamp } from "../report/svg";
import { isOne, type Row } from "../util";
import { avg, condition, groups, type Attempt, type Study } from "./metrics";

// Fixed colour per ending; the order is also the stacking order
export const ENDINGS = [
  { key: "passed", label: "Passed", color: "#2a78d6", tint: "#2a78d6" },
  { key: "wrong", label: "Wrong result", color: "#eb6834", tint: "#fbe1d6" },
  { key: "budget", label: "Out of time or budget", color: "#6250d6", tint: "#e0dcf7" },
  { key: "pending", label: "Awaiting score", color: "#9a9993", tint: "#ecebe7" },
  { key: "notrun", label: "Not run", color: "#c9c8c2", tint: "#ecebe7" },
] as const;
export type Ending = (typeof ENDINGS)[number]["key"];

/** One of five endings for an attempt; a limit is kept apart from a wrong result. */
export function ending(r: Attempt): Ending {
  if (r.outcome === "passed") return "passed";
  if (r.outcome === "pending") return "pending";
  if (r.outcome !== "failed") return "notrun";
  return r.status === "resource_limit" || r.failure_class === "resource_limit" ? "budget" : "wrong";
}

/** Short reason for a cell in the task matrix. */
export function endingLabel(r: Attempt): string {
  const e = ending(r);
  if (e === "passed") return "pass";
  if (e === "pending") return "awaiting score";
  if (e === "notrun") return "not run";
  const reason = String(r.reason ?? "");
  if (e === "budget") {
    if (/timed out|timeout/i.test(reason)) return "timed out";
    return reason.split(":")[0].replaceAll("_", " ").slice(0, 16) || "limit";
  }
  return String(r.failure_class || "failed").replaceAll("_", " ");
}

const share = (n: number, d: number) => (d ? n / d : null);
const model = (r: Row) => String(r.model);
/** Two header lines for a condition column: the model, then variant and context. */
const header = (r: Row): [string, string] => [model(r), `${r.variant}${r.context ? ` / ${r.context}` : ""}`];

function outcomes(gs: [string, Attempt[]][], labels: string[], left: number, title: string): string {
  const top = Math.max(1, ...gs.map(([, rs]) => rs.length));
  const width = 460;
  const used = ENDINGS.filter((e) => gs.some(([, rs]) => rs.some((r) => ending(r) === e.key)));
  const svg = new Svg(left + width + 190, 112 + gs.length * 30);
  svg.title(`How attempts ended: ${title}`, "Attempts per condition. A limit (timeout, context or call budget) is counted apart from a wrong result.");
  svg.legend(20, 66, used.map((e) => [e.color, e.label]));
  gs.forEach(([, rs], i) => {
    const y = 84 + i * 30;
    svg.text(left - 10, y + 15, labels[i], 11, "end", INK);
    let x = left;
    for (const e of used) {
      const n = rs.filter((r) => ending(r) === e.key).length;
      if (!n) continue;
      const w = (n / top) * width;
      // 2px surface gap between segments
      svg.rect(x, y, Math.max(w - 2, 1), 22, e.color);
      if (w >= 18) svg.text(x + (w - 2) / 2, y + 15, String(n), 11, "middle", e.key === "notrun" || e.key === "pending" ? INK : "#ffffff");
      x += w;
    }
    const passed = rs.filter((r) => ending(r) === "passed").length;
    const ran = rs.filter((r) => ending(r) !== "notrun").length;
    svg.text(left + width + 12, y + 15, `${passed} of ${ran} run passed`, 11, "start", INK2);
  });
  return svg.finish("Attempt endings by condition");
}

interface Stage {
  label: string;
  /** Attempts the stage applies to. */
  of: (r: Attempt) => boolean;
  reached: (r: Attempt) => boolean;
}

function progress(s: Study, gs: [string, Attempt[]][], labels: string[], left: number): string | null {
  const turns = new Map(groups(s.turns ?? [], (t) => t.run_id));
  const calls = new Map(groups(s.calls ?? [], (c) => c.run_id));
  if (!turns.size) return null;
  const ran = (r: Attempt) => ending(r) !== "notrun";
  const needsTool = (r: Attempt) => ran(r) && Number(r.expected_calls) > 0;
  const stages: Stage[] = [
    { label: "Model replied", of: ran, reached: (r) => (turns.get(r.id) ?? []).some((t) => String(t.raw_text ?? "") !== "") },
    // The attempt total is only written at evaluation, so the call rows count too
    { label: "Called a tool", of: needsTool, reached: (r) => Number(r.attempted_calls) > 0 || (calls.get(r.id) ?? []).length > 0 },
    { label: "Call was valid", of: needsTool, reached: (r) => Number(r.valid_tool_calls) > 0 },
    { label: "Tool succeeded", of: needsTool, reached: (r) => (calls.get(r.id) ?? []).some((c) => isOne(c.ok)) },
    { label: "Gave an answer", of: ran, reached: (r) => (turns.get(r.id) ?? []).some((t) => t.parse_status === "final") },
    { label: "Passed", of: ran, reached: (r) => r.outcome === "passed" },
  ];
  const cell = 104;
  const svg = new Svg(left + stages.length * cell + 30, 118 + gs.length * 30);
  svg.title(
    "How far attempts got",
    "Share of run attempts that reached each step. The three tool steps count only tasks that need a tool call.",
  );
  stages.forEach((st, j) => svg.text(left + j * cell + (cell - 4) / 2, 78, st.label, 11, "middle", INK));
  gs.forEach(([, rs], i) => {
    const y = 90 + i * 30;
    svg.text(left - 10, y + 17, labels[i], 11, "end", INK);
    stages.forEach((st, j) => {
      const base = rs.filter(st.of);
      const n = base.filter(st.reached).length;
      const v = share(n, base.length);
      const x = left + j * cell;
      svg.rect(x, y, cell - 4, 26, v === null ? GRID : ramp(v));
      svg.text(x + (cell - 4) / 2, y + 17, v === null ? "n/a" : `${n}/${base.length}`, 11, "middle", v === null ? INK2 : onRamp(v));
    });
  });
  return svg.finish("Steps reached by condition");
}

function inferenceTime(gs: [string, Attempt[]][], labels: string[], left: number): string | null {
  const parts = [
    { label: "Reading the prompt (prefill)", color: "#2a78d6" },
    { label: "Writing the reply (decode)", color: "#eb6834" },
    { label: "Everything else", color: "#c9c8c2" },
  ];
  const rows = gs.map(([, rs]) => {
    // Server timings exist only when every model call returned
    const timed = rs.filter((r) => r.wall_ms !== null && Number(r.prefill_ms) > 0 && Number(r.decode_ms) > 0 && Number(r.generated_tokens) > 0);
    const mean = (f: (r: Attempt) => number) => avg(timed.map(f));
    const prefill = mean((r) => Number(r.prefill_ms) / 1000);
    const decode = mean((r) => Number(r.decode_ms) / 1000);
    const wall = mean((r) => Number(r.wall_ms) / 1000);
    return {
      n: timed.length,
      total: rs.length,
      values: prefill === null || decode === null || wall === null ? null : [prefill, decode, Math.max(0, wall - prefill - decode)],
      prefillRate: avg(timed.map((r) => r.prefill_tokens_s)),
      decodeRate: avg(timed.map((r) => r.decode_tokens_s)),
    };
  });
  if (!rows.some((r) => r.values)) return null;
  const top = nice(Math.max(1, ...rows.map((r) => (r.values ? r.values.reduce((a, b) => a + b, 0) : 0))), 5);
  const width = 400;
  const svg = new Svg(left + width + 330, 130 + gs.length * 30);
  svg.title(
    "Where the time goes in attempts whose model calls returned",
    "Mean seconds per attempt. Attempts with a timed-out call have no server timing and are left out; the count is on the right.",
  );
  svg.legend(20, 66, parts.map((p) => [p.color, p.label]));
  const bottom = 84 + gs.length * 30;
  for (const tick of axis(top, 5)) {
    const x = left + (tick / top) * width;
    svg.line(x, 80, x, bottom, GRID, 1);
    svg.text(x, bottom + 16, compact(tick), 10, "middle", INK2);
  }
  svg.text(left + width / 2, bottom + 34, "Seconds per attempt", 11, "middle", INK);
  rows.forEach((r, i) => {
    const y = 84 + i * 30;
    svg.text(left - 10, y + 15, labels[i], 11, "end", INK);
    if (!r.values) {
      svg.text(left + 6, y + 15, "no attempt with server timing", 11, "start", INK2);
    } else {
      let x = left;
      r.values.forEach((v, j) => {
        const w = (v / top) * width;
        if (w > 0) svg.rect(x, y, Math.max(w - 2, 1), 22, parts[j].color);
        x += w;
      });
    }
    const rate = (v: number | null) => (v === null ? "n/a" : v >= 10 ? v.toFixed(0) : v.toFixed(2));
    svg.text(
      left + width + 12,
      y + 15,
      r.n ? `${r.n}/${r.total} attempts · ${rate(r.prefillRate)} tok/s in, ${rate(r.decodeRate)} tok/s out` : `0/${r.total} attempts`,
      11,
      "start",
      INK2,
    );
  });
  return svg.finish("Prefill, decode and other time per attempt");
}

function checks(s: Study, gs: [string, Attempt[]][], labels: string[], left: number): string | null {
  const byRun = new Map(groups(s.checks ?? [], (c) => c.run_id));
  const kinds = [...new Set((s.checks ?? []).map((c) => String(c.kind)))].sort();
  if (!kinds.length) return null;
  const names: Record<string, string> = {
    answer: "Answer",
    call: "Right call",
    call_order: "Call order",
    calls_at_most: "Call count",
    file: "File state",
    no_call: "No forbidden call",
    output_file: "Output file",
    state: "Tool state",
  };
  const cell = 118;
  const svg = new Svg(left + kinds.length * cell + 30, 118 + gs.length * 30);
  svg.title(
    "Which checks pass",
    "Checks passed out of checks evaluated, by kind. Only attempts that reached evaluation have checks.",
  );
  kinds.forEach((k, j) => svg.text(left + j * cell + (cell - 4) / 2, 78, names[k] ?? k.replaceAll("_", " "), 11, "middle", INK));
  gs.forEach(([, rs], i) => {
    const y = 90 + i * 30;
    svg.text(left - 10, y + 17, labels[i], 11, "end", INK);
    const mine = rs.flatMap((r) => byRun.get(r.id) ?? []);
    kinds.forEach((k, j) => {
      const of = mine.filter((c) => c.kind === k);
      const n = of.filter((c) => isOne(c.passed)).length;
      const v = share(n, of.length);
      const x = left + j * cell;
      svg.rect(x, y, cell - 4, 26, v === null ? GRID : ramp(v));
      svg.text(x + (cell - 4) / 2, y + 17, v === null ? "n/a" : `${n}/${of.length}`, 11, "middle", v === null ? INK2 : onRamp(v));
    });
  });
  return svg.finish("Check pass counts by kind");
}

function memoryFit(s: Study, rows: Attempt[]): string | null {
  const ms = groups(
    rows.filter((r) => r.observed && Number(r.inference_peak_bytes) > 0),
    model,
  ).sort(([a], [b]) => a.localeCompare(b));
  if (!ms.length) return null;
  const mib = (b: unknown) => Number(b) / 1048576;
  const total = Number(s.definition.total_memory_bytes) > 0 ? mib(s.definition.total_memory_bytes) : null;
  const data = ms.map(([name, rs]) => {
    const faults = rs
      .filter((r) => typeof r.major_faults === "number" && Number(r.wall_ms) > 0)
      .map((r) => Number(r.major_faults) / (Number(r.wall_ms) / 1000))
      .sort((a, b) => a - b);
    return {
      name,
      inference: Math.max(...rs.map((r) => mib(r.inference_peak_bytes))),
      harness: Math.max(0, ...rs.map((r) => mib(r.harness_peak_bytes ?? 0))),
      faults: faults.length ? faults[Math.floor(faults.length / 2)] : null,
    };
  });
  const left = Math.max(180, ...data.map((d) => textWidth(d.name, 11) + 28));
  const width = 300;
  const memTop = nice(Math.max(total ?? 0, ...data.map((d) => d.inference + d.harness)), 4);
  const faultTop = nice(Math.max(1, ...data.map((d) => d.faults ?? 0)), 4);
  const right = left + width + 150;
  const svg = new Svg(right + width + 90, 142 + data.length * 30);
  svg.title(
    "Does the model fit in memory",
    "Left: largest sampled process memory per model. Right: median major page faults per second, which stay near zero when the weights stay loaded.",
  );
  svg.legend(20, 66, [
    ["#2a78d6", "Inference server"],
    ["#eb6834", "Harness"],
  ]);
  const bottom = 96 + data.length * 30;
  for (const tick of axis(memTop, 4)) {
    const x = left + (tick / memTop) * width;
    svg.line(x, 90, x, bottom, GRID, 1);
    svg.text(x, bottom + 16, compact(tick), 10, "middle", INK2);
  }
  for (const tick of axis(faultTop, 4)) {
    const x = right + (tick / faultTop) * width;
    svg.line(x, 90, x, bottom, GRID, 1);
    svg.text(x, bottom + 16, compact(tick), 10, "middle", INK2);
  }
  svg.text(left + width / 2, bottom + 34, "MiB", 11, "middle", INK);
  svg.text(right + width / 2, bottom + 34, "Major page faults per second", 11, "middle", INK);
  if (total !== null) {
    const x = left + (total / memTop) * width;
    svg.line(x, 84, x, bottom, INK, 1.5);
    svg.text(x, 80, `device memory ${total.toFixed(0)} MiB`, 10, "end", INK);
  }
  data.forEach((d, i) => {
    const y = 96 + i * 30;
    svg.text(left - 10, y + 15, d.name, 11, "end", INK);
    const a = (d.inference / memTop) * width;
    const b = (d.harness / memTop) * width;
    svg.rect(left, y, Math.max(a - 2, 1), 22, "#2a78d6");
    if (b > 0) svg.rect(left + a, y, Math.max(b, 1), 22, "#eb6834");
    svg.text(left + a + b + 8, y + 15, `${(d.inference + d.harness).toFixed(0)}`, 11, "start", INK2);
    if (d.faults === null) svg.text(right + 6, y + 15, "not recorded", 11, "start", INK2);
    else {
      svg.rowBar(right, y, (d.faults / faultTop) * width, 22, "#6250d6", 1);
      svg.text(right + (d.faults / faultTop) * width + 8, y + 15, d.faults < 10 ? d.faults.toFixed(1) : d.faults.toFixed(0), 11, "start", INK2);
    }
  });
  return svg.finish("Memory use and paging by model");
}

function taskOutcomes(s: Study, rows: Attempt[], gs: [string, Attempt[]][], prefix: string): [string, string][] {
  const out: [string, string][] = [];
  const taskLabels = new Map<string, string>();
  for (const [category, rs] of groups(rows, (r) => r.category || "uncategorized").sort(([a], [b]) => a.localeCompare(b)))
    for (const task of [...new Set(rs.map((r) => String(r.case_id)))].sort()) taskLabels.set(task, `${category} / ${task}`);
  const tasks = [...taskLabels.keys()];
  const cell = 132;
  for (let start = 0; start < tasks.length; start += 25) {
    for (let col = 0; col < gs.length; col += 6) {
      const chunk = tasks.slice(start, start + 25);
      const conditions = gs.slice(col, col + 6);
      const labelWidth = Math.max(220, ...chunk.map((t) => textWidth(taskLabels.get(t)!, 10) + 20));
      const used = ENDINGS.filter((e) => rows.some((r) => ending(r) === e.key));
      const svg = new Svg(labelWidth + conditions.length * cell + 30, 132 + chunk.length * 28);
      svg.title(
        `What happened on each task: ${s.definition.suite?.name ?? s.id}`,
        "One cell per task and condition, with the reason it ended. Repeated attempts show passes out of attempts.",
      );
      svg.legend(20, 66, used.map((e) => [e.tint, e.label]));
      conditions.forEach(([, rs], j) => {
        const [top, sub] = header(rs[0]);
        const x = labelWidth + j * cell + (cell - 4) / 2;
        svg.text(x, 90, top.length > 20 ? `${top.slice(0, 19)}…` : top, 10.5, "middle", INK);
        svg.text(x, 104, sub, 9.5, "middle", INK2);
      });
      chunk.forEach((task, i) => {
        const y = 112 + i * 28;
        svg.text(labelWidth - 8, y + 17, taskLabels.get(task)!, 10, "end", INK);
        conditions.forEach(([, rs], j) => {
          const x = labelWidth + j * cell;
          const mine = rs.filter((r) => r.case_id === task);
          if (!mine.length) {
            svg.rect(x, y, cell - 4, 25, SURFACE);
            svg.text(x + (cell - 4) / 2, y + 17, "–", 10, "middle", INK2);
            return;
          }
          // The most frequent ending decides the colour
          const [kind] = groups(mine, ending).sort((a, b) => b[1].length - a[1].length)[0];
          const style = ENDINGS.find((e) => e.key === kind)!;
          const passes = mine.filter((r) => ending(r) === "passed").length;
          const label = mine.length === 1 ? endingLabel(mine[0]) : `${passes}/${mine.length} pass`;
          svg.rect(x, y, cell - 4, 25, style.tint);
          svg.text(x + (cell - 4) / 2, y + 17, label, 10, "middle", kind === "passed" ? "#ffffff" : INK);
        });
      });
      out.push([`${prefix}-tasks-outcome-${start / 25 + 1}-${col / 6 + 1}.svg`, svg.finish("Task outcome matrix")]);
    }
  }
  return out;
}

/** The explanatory figures for one study, in reading order. */
export function figures(s: Study, rows: Attempt[], prefix: string, labels: string[], left: number): [string, string][] {
  const gs = groups(rows, condition);
  if (!gs.length) return [];
  const title = `${s.definition.suite?.name ?? s.id} (${s.definition.device ?? "unknown device"})`;
  const out: [string, string | null][] = [
    [`${prefix}-outcomes.svg`, outcomes(gs, labels, left, title)],
    [`${prefix}-progress.svg`, progress(s, gs, labels, left)],
    [`${prefix}-checks.svg`, checks(s, gs, labels, left)],
    [`${prefix}-bottlenecks.svg`, inferenceTime(gs, labels, left)],
    [`${prefix}-memory-fit.svg`, memoryFit(s, rows)],
  ];
  return [...out.filter((f): f is [string, string] => f[1] !== null), ...taskOutcomes(s, rows, gs, prefix)];
}
