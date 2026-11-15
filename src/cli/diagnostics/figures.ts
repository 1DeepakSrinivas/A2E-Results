// Figures that explain outcomes, drawn from the stored attempt, turn, call and check rows.
import { Svg, INK, INK2, GRID, SURFACE, nice, axis, compact, textWidth, series } from "../report/svg";
import type { Row } from "../util";
import { avg, condition, groups, summarize, type Attempt, type Study } from "./metrics";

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

/** Conditions of one model, kept together so models can be compared row group by row group. */
interface ModelGroup {
  model: string;
  color: string;
  rows: { label: string; rs: Attempt[]; m: ReturnType<typeof summarize> }[];
}
function byModel(gs: [string, Attempt[]][]): ModelGroup[] {
  const names = [...new Set(gs.map(([, rs]) => model(rs[0])))].sort();
  return names.map((name, i) => ({
    model: name,
    color: series(i),
    rows: gs
      .filter(([, rs]) => model(rs[0]) === name)
      .map(([, rs]) => ({ label: `${rs[0].variant}${rs[0].context ? ` / ${rs[0].context}` : ""}`, rs, m: summarize(rs) })),
  }));
}
/** Why a condition has nothing to plot, or null when it has completed model calls. */
function deadReason(rs: Attempt[]): string | null {
  if (rs.some((r) => Number(r.generated_tokens) > 0)) return null;
  const timed = rs.filter((r) => /timed out|timeout/i.test(String(r.reason ?? ""))).length;
  const skipped = rs.filter((r) => ending(r) === "notrun").length;
  const parts = [timed ? `${timed} timed out` : "", skipped ? `${skipped} not run` : ""].filter(Boolean);
  return `no model call completed${parts.length ? ` (${parts.join(", ")})` : ""}`;
}
/** Wilson 95% interval for k passes of n. */
function wilson(k: number, n: number): [number, number] | null {
  if (!n) return null;
  const z = 1.96, p = k / n, d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

interface Panel {
  title: string;
  unit: string;
  value: (row: ModelGroup["rows"][number]) => number | null;
  format: (v: number) => string;
  /** Text when a live condition has no value. */
  missing: string;
  whisker?: (row: ModelGroup["rows"][number]) => [number, number] | null;
  /** Second mark on the same scale, such as a peak. */
  mark?: (row: ModelGroup["rows"][number]) => number | null;
  /** Labelled vertical limits. */
  limits?: { value: number; label: string }[];
  top?: number;
}

const ROW = 24;
/** Bars for every condition, grouped by model, one panel per measure. */
function panelFigure(title: string, subtitle: string, name: string, models: ModelGroup[], panels: Panel[], markDead: boolean, markLabel?: string): string {
  const left = Math.max(170, ...models.flatMap((g) => [textWidth(g.model, 11.5) + 30, ...g.rows.map((r) => textWidth(r.label, 11) + 44)]));
  const width = 210, gap = 96;
  const span = panels.length * (width + gap);
  const rowsTotal = models.reduce((n, g) => n + g.rows.length, 0);
  const topY = 108;
  const bottom = topY + rowsTotal * ROW + models.length * 26;
  const svg = new Svg(left + span + 10, bottom + 46);
  svg.title(title, subtitle);
  const legend: [string, string][] = models.map((g) => [g.color, g.model]);
  const end = svg.legend(20, 66, legend);
  if (markLabel) {
    svg.line(end + 4, 56, end + 4, 68, INK, 2);
    svg.text(end + 12, 66, markLabel, 11, "start", INK2);
  }
  const tops = panels.map((p) => {
    const values = models.flatMap((g) => g.rows.flatMap((r) => [p.value(r), p.mark?.(r) ?? null, p.whisker?.(r)?.[1] ?? null]));
    const limit = Math.max(0, ...(p.limits ?? []).map((l) => l.value));
    const most = Math.max(limit, ...values.filter((v): v is number => v !== null));
    return p.top ?? nice(most > 0 ? most : 1, 4);
  });
  panels.forEach((p, j) => {
    const x0 = left + j * (width + gap);
    svg.text(x0, 92, p.title, 11.5, "start", INK);
    for (const tick of axis(tops[j], 4)) {
      const x = x0 + (tick / tops[j]) * width;
      svg.line(x, topY - 6, x, bottom, GRID, 1);
      svg.text(x, bottom + 15, compact(tick), 10, "middle", INK2);
    }
    svg.text(x0 + width / 2, bottom + 33, p.unit, 10.5, "middle", INK2);
    (p.limits ?? []).forEach((l, n) => {
      const x = x0 + (l.value / tops[j]) * width;
      svg.dashed(x, topY, x, bottom, INK2);
      // The first label sits left of its line and the second right, so two limits do not collide
      svg.text(x + (n ? 4 : -4), topY + 8, l.label, 9.5, n ? "start" : "end", INK2);
    });
  });
  let y = topY;
  for (const g of models) {
    svg.text(20, y + 14, g.model, 11.5, "start", INK);
    y += 22;
    for (const r of g.rows) {
      svg.text(left - 10, y + 15, r.label, 11, "end", INK2);
      const dead = markDead ? deadReason(r.rs) : null;
      if (dead) {
        // One thin marked row instead of a row of zero bars
        svg.rect(left, y + 9, span - gap, 3, GRID);
        svg.text(left + 8, y + 7, dead, 10, "start", INK2);
      } else {
        panels.forEach((p, j) => {
          const x0 = left + j * (width + gap);
          const v = p.value(r);
          if (v === null) {
            svg.text(x0 + 4, y + 15, p.missing, 10, "start", INK2);
            return;
          }
          const w = (v / tops[j]) * width;
          svg.rowBar(x0, y + 3, Math.max(w, 1), 16, g.color, 1);
          const ci = p.whisker?.(r);
          if (ci) svg.line(x0 + (ci[0] / tops[j]) * width, y + 11, x0 + (ci[1] / tops[j]) * width, y + 11, INK, 1.5);
          const mk = p.mark?.(r) ?? null;
          if (mk !== null) svg.line(x0 + (mk / tops[j]) * width, y + 1, x0 + (mk / tops[j]) * width, y + 21, INK, 2);
          const edge = Math.max(w, ci ? (ci[1] / tops[j]) * width : 0, mk !== null ? (mk / tops[j]) * width : 0);
          svg.text(x0 + edge + 6, y + 15, p.format(v), 10.5, "start", INK);
        });
      }
      y += ROW;
    }
    y += 4;
  }
  return svg.finish(title);
}

const secs = (v: number) => (v >= 100 ? `${v.toFixed(0)} s` : `${v.toFixed(1)} s`);
const rate = (v: number) => (v >= 10 ? v.toFixed(0) : v.toFixed(2));

function performance(models: ModelGroup[], title: string): string {
  return panelFigure(
    `Task performance by model and harness setup: ${title}`,
    "One row per harness setup, grouped by model. Pass rate shows a 95% interval. Cost counts the time of failed attempts too.",
    "performance",
    models,
    [
      {
        title: "Pass rate",
        unit: "% of scored attempts",
        top: 100,
        value: (r) => (r.m.scored ? (r.m.successes / r.m.scored) * 100 : null),
        whisker: (r) => wilson(r.m.successes, r.m.scored)?.map((v) => v * 100) as [number, number] | null,
        format: (v) => `${v.toFixed(0)}%`,
        missing: "not scored",
      },
      {
        title: "Time per attempt",
        unit: "median seconds",
        value: (r) => {
          const xs = r.rs.filter((a) => a.wall_ms !== null && ending(a) !== "notrun").map((a) => Number(a.wall_ms) / 1000).sort((a, b) => a - b);
          return xs.length ? xs[Math.floor(xs.length / 2)] : null;
        },
        format: secs,
        missing: "no timing",
      },
      {
        title: "Cost of one passed task",
        unit: "seconds per pass",
        value: (r) => r.m.totalSecondsPerSuccess,
        format: secs,
        missing: "no passes",
      },
    ],
    true,
  );
}

function speed(models: ModelGroup[], title: string): string {
  return panelFigure(
    `Token speed by model and harness setup: ${title}`,
    "Mean over attempts with server timing. Reading is prompt processing (prefill); writing is generation (decode).",
    "speed",
    models,
    [
      { title: "Reading the prompt", unit: "tokens per second", value: (r) => r.m.prefillTokensS, format: rate, missing: "no timing" },
      { title: "Writing the reply", unit: "tokens per second", value: (r) => r.m.decodeTokensS, format: rate, missing: "no timing" },
      {
        title: "Prompt tokens read per attempt",
        unit: "tokens",
        value: (r) => avg(r.rs.filter((a) => Number(a.prompt_tokens) > 0).map((a) => Number(a.prompt_tokens) - Number(a.cached_tokens ?? 0))),
        format: (v) => v.toFixed(0),
        missing: "no timing",
      },
    ],
    true,
  );
}

const MIB = 1048576;
function hardware(s: Study, models: ModelGroup[], title: string): string | null {
  if (!models.some((g) => g.rows.some((r) => r.m.resources.combined_bytes.mean !== null || r.m.resources.temperature_c.mean !== null))) return null;
  const total = Number(s.definition.total_memory_bytes) > 0 ? Number(s.definition.total_memory_bytes) / MIB : null;
  const pi = s.definition.device === "pi3bplus";
  const paging = (r: ModelGroup["rows"][number]) => {
    const xs = r.rs.filter((a) => typeof a.major_faults === "number" && Number(a.wall_ms) > 0).map((a) => Number(a.major_faults) / (Number(a.wall_ms) / 1000)).sort((a, b) => a - b);
    return xs.length ? xs[Math.floor(xs.length / 2)] : null;
  };
  return panelFigure(
    `Memory, temperature and paging against the device limits: ${title}`,
    "Bars are averages during attempts. Paging is median major page faults per second; it stays near zero when the weights stay in memory.",
    "hardware",
    models,
    [
      {
        title: "Memory (inference + harness)",
        unit: "MiB",
        value: (r) => (r.m.resources.combined_bytes.mean === null ? null : r.m.resources.combined_bytes.mean / MIB),
        mark: (r) => (r.m.resources.combined_bytes.maxPeak === null ? null : r.m.resources.combined_bytes.maxPeak / MIB),
        limits: total === null ? [] : [{ value: total, label: `device ${total.toFixed(0)} MiB` }],
        format: (v) => v.toFixed(0),
        missing: "not sampled",
      },
      {
        title: "Temperature",
        unit: "degrees C",
        value: (r) => r.m.resources.temperature_c.mean,
        mark: (r) => r.m.resources.temperature_c.maxPeak,
        // Pi 3B+ firmware: clock reduced from 60 C, throttled from 80 C
        limits: pi ? [{ value: 60, label: "soft limit 60" }, { value: 80, label: "throttle 80" }] : [],
        format: (v) => v.toFixed(1),
        missing: "not sampled",
      },
      { title: "Paging", unit: "major page faults per second", value: paging, format: (v) => (v < 10 ? v.toFixed(1) : v.toFixed(0)), missing: "not recorded" },
    ],
    false,
    "highest sample",
  );
}

/** Temperature and memory through each attempt, one column per model. */
function timeline(s: Study, rows: Attempt[], models: ModelGroup[], title: string): string | null {
  const samples = new Map(groups(s.samples ?? [], (x) => x.run_id));
  const runs = models.map((g) => g.rows.flatMap((r) => r.rs).filter((r) => (samples.get(r.id) ?? []).length > 2));
  if (!runs.some((r) => r.length)) return null;
  const measures = [
    { label: "Temperature, degrees C", get: (x: Row) => (typeof x.temperature_c === "number" ? x.temperature_c : null), zero: false },
    { label: "Memory, MiB", get: (x: Row) => (typeof x.inference_bytes === "number" ? (x.inference_bytes + Number(x.harness_bytes ?? 0)) / MIB : null), zero: true },
  ].filter((m) => (s.samples ?? []).some((x) => m.get(x) !== null));
  if (!measures.length) return null;
  const left = 64, width = 250, height = 130, gapX = 46, gapY = 46;
  const svg = new Svg(left + models.length * (width + gapX), 116 + measures.length * (height + gapY) + 10);
  svg.title(`Temperature and memory during attempts: ${title}`, "One line per attempt, from the stored samples. Each model has its own time axis; the vertical scale is shared across models.");
  const total = Number(s.definition.total_memory_bytes) > 0 ? Number(s.definition.total_memory_bytes) / MIB : null;
  measures.forEach((m, k) => {
    const all = rows.flatMap((r) => (samples.get(r.id) ?? []).map(m.get)).filter((v): v is number => v !== null);
    if (!all.length) return;
    const lo = m.zero ? 0 : Math.floor(Math.min(...all) - 1);
    const hi = m.zero ? nice(Math.max(...all, total ?? 0), 4) : Math.ceil(Math.max(...all) + 1);
    const y0 = 116 + k * (height + gapY);
    const py = (v: number) => y0 + height - ((v - lo) / (hi - lo)) * height;
    models.forEach((g, i) => {
      const x0 = left + i * (width + gapX);
      if (k === 0) {
        svg.rect(x0, 64, 10, 10, g.color);
        svg.text(x0 + 15, 73, g.model, 11.5, "start", INK);
      }
      const steps = m.zero ? axis(hi, 4) : [lo, (lo + hi) / 2, hi];
      for (const t of steps) {
        svg.line(x0, py(t), x0 + width, py(t), GRID, 1);
        if (i === 0) svg.text(x0 - 6, py(t) + 3, compact(t), 10, "end", INK2);
      }
      if (m.zero && total !== null) {
        svg.dashed(x0, py(total), x0 + width, py(total), INK2);
        if (i === 0) svg.text(x0 + 4, py(total) - 4, "device memory", 9.5, "start", INK2);
      }
      const mine = runs[i];
      if (!mine.length) {
        svg.text(x0 + width / 2, y0 + height / 2, "no samples", 10.5, "middle", INK2);
        return;
      }
      const span = Math.max(1, ...mine.map((r) => Math.max(...(samples.get(r.id) ?? []).map((x) => Number(x.t_ms)))));
      // At most 60 attempts and about 120 points per line keep the file small
      for (const r of mine.slice(0, 60)) {
        const xs = samples.get(r.id) ?? [];
        const step = Math.max(1, Math.floor(xs.length / 120));
        const pts = xs
          .filter((_, n) => n % step === 0)
          .map((x): [number, number] | null => (m.get(x) === null ? null : [x0 + (Number(x.t_ms) / span) * width, py(m.get(x)!)]))
          .filter((p): p is [number, number] => p !== null);
        svg.trace(pts, g.color, 0.4);
      }
      svg.text(x0, y0 + height + 15, "0", 10, "start", INK2);
      svg.text(x0 + width, y0 + height + 15, `${(span / 1000).toFixed(0)} s`, 10, "end", INK2);
      if (k === measures.length - 1) svg.text(x0 + width / 2, y0 + height + 30, "Seconds into the attempt", 10.5, "middle", INK2);
    });
    svg.text(left, y0 - 8, m.label, 11, "start", INK);
  });
  return svg.finish("Temperature and memory during attempts");
}

/** What the hardware limits cost: one dot per attempt. */
function constraints(s: Study, models: ModelGroup[], title: string): string | null {
  const threads = Number(s.definition.runtime?.threads) || 1;
  const panels = [
    {
      title: "Paging against CPU use",
      x: "Major page faults per second",
      y: "CPU in use, % of threads",
      point: (r: Attempt): [number, number] | null =>
        typeof r.major_faults === "number" && Number(r.wall_ms) > 0 && Number(r.cpu_time_ms) > 0
          ? [Number(r.major_faults) / (Number(r.wall_ms) / 1000), Math.min(100, (Number(r.cpu_time_ms) / Number(r.wall_ms) / threads) * 100)]
          : null,
      top: 100 as number | null,
    },
    {
      title: "Temperature against writing speed",
      x: "Mean temperature, degrees C",
      y: "Reply tokens per second",
      point: (r: Attempt): [number, number] | null =>
        r.resources.temperature_c.mean !== null && r.decode_tokens_s !== null ? [r.resources.temperature_c.mean, r.decode_tokens_s] : null,
      top: null as number | null,
    },
  ]
    .map((p) => ({ ...p, data: models.map((g) => g.rows.flatMap((r) => r.rs).map(p.point).filter((v): v is [number, number] => v !== null)) }))
    .filter((p) => p.data.flat().length >= 3);
  if (!panels.length) return null;
  const left = 70, width = 330, height = 220, gap = 90;
  const svg = new Svg(left + panels.length * (width + gap), 96 + height + 60);
  svg.title(`What the hardware limits cost: ${title}`, "One dot per attempt. Attempts without the two values, such as a timed-out call with no token rate, are not drawn.");
  svg.legend(20, 66, models.map((g) => [g.color, g.model]));
  panels.forEach((p, j) => {
    const x0 = left + j * (width + gap), y0 = 100;
    const all = p.data.flat();
    const xmin = j === 1 ? Math.floor(Math.min(...all.map((d) => d[0])) - 1) : 0;
    const xmax = j === 1 ? Math.ceil(Math.max(...all.map((d) => d[0])) + 1) : nice(Math.max(1, ...all.map((d) => d[0])), 4);
    const ymax = p.top ?? nice(Math.max(1e-9, ...all.map((d) => d[1])), 4);
    const px = (v: number) => x0 + ((v - xmin) / (xmax - xmin)) * width;
    const py = (v: number) => y0 + height - (v / ymax) * height;
    svg.text(x0, y0 - 10, p.title, 11.5, "start", INK);
    for (const t of axis(ymax, 4)) {
      svg.line(x0, py(t), x0 + width, py(t), GRID, 1);
      svg.text(x0 - 6, py(t) + 3, compact(t), 10, "end", INK2);
    }
    const xt = j === 1 ? [xmin, (xmin + xmax) / 2, xmax] : axis(xmax, 4);
    for (const t of xt) svg.text(px(t), y0 + height + 15, compact(t), 10, "middle", INK2);
    svg.text(x0 + width / 2, y0 + height + 33, p.x, 10.5, "middle", INK2);
    svg.text(x0, y0 + height + 50, `Vertical: ${p.y}`, 10.5, "start", INK2);
    p.data.forEach((points, i) => points.forEach(([a, b]) => svg.dot(px(a), py(b), models[i].color)));
  });
  return svg.finish("Cost of hardware limits per attempt");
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
  const models = byModel(gs);
  const out: [string, string | null][] = [
    [`${prefix}-performance.svg`, performance(models, title)],
    [`${prefix}-speed.svg`, speed(models, title)],
    [`${prefix}-outcomes.svg`, outcomes(gs, labels, left, title)],
    [`${prefix}-hardware.svg`, hardware(s, models, title)],
    [`${prefix}-timeline.svg`, timeline(s, rows, models, title)],
    [`${prefix}-constraints.svg`, constraints(s, models, title)],
  ];
  return [...out.filter((f): f is [string, string] => f[1] !== null), ...taskOutcomes(s, rows, gs, prefix)];
}
