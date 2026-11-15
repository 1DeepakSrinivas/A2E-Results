// Descriptive figures and statistics: raw attempts and turns, no thresholds and no summary choice.
import { Svg, INK, INK2, GRID, nice, axis, compact, textWidth, series } from "../report/svg";
import { isOne, type Row } from "../util";
import { ENDINGS, ending } from "./figures";
import { condition, groups, type Attempt, type Study } from "./metrics";

const model = (r: Row) => String(r.model);
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
type Point = [number, number];

/** Least-squares line; null with fewer than three points or no spread in x. */
export function fit(points: Point[]): { slope: number; intercept: number; r2: number; n: number } | null {
  const n = points.length;
  if (n < 3) return null;
  const mx = points.reduce((a, p) => a + p[0], 0) / n;
  const my = points.reduce((a, p) => a + p[1], 0) / n;
  const sxx = points.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
  const syy = points.reduce((a, p) => a + (p[1] - my) ** 2, 0);
  const sxy = points.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0);
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  return { slope, intercept: my - slope * mx, r2: syy === 0 ? 1 : (sxy * sxy) / (sxx * syy), n };
}

/** Spearman rank correlation with average ranks for ties; null under five pairs or without spread. */
export function spearman(points: Point[]): number | null {
  if (points.length < 5) return null;
  const rank = (xs: number[]) => {
    const order = xs.map((v, i) => [v, i] as Point).sort((a, b) => a[0] - b[0]);
    const out = new Array<number>(xs.length);
    for (let i = 0; i < order.length; ) {
      let j = i;
      while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
      for (let k = i; k <= j; k++) out[order[k][1]] = (i + j) / 2 + 1;
      i = j + 1;
    }
    return out;
  };
  const rx = rank(points.map((p) => p[0]));
  const ry = rank(points.map((p) => p[1]));
  const line = fit(rx.map((x, i): Point => [x, ry[i]]));
  if (!line) return null;
  const sy = ry.reduce((a, y) => a + (y - (ry.length + 1) / 2) ** 2, 0);
  return sy === 0 ? null : Math.sign(line.slope) * Math.sqrt(line.r2);
}

/** Per-turn rows joined to their attempt's model. */
function turnsByModel(s: Study, rows: Attempt[]): Map<string, Row[]> {
  const owner = new Map(rows.map((r) => [r.id, model(r)]));
  return new Map(groups((s.turns ?? []).filter((t) => owner.has(t.run_id)), (t) => owner.get(t.run_id)!));
}

/** Every attempt as a dot on a time axis, coloured by how it ended. */
function attempts(gs: [string, Attempt[]][], labels: string[], left: number, title: string): string | null {
  const timed = gs.map(([, rs]) => rs.filter((r) => r.wall_ms !== null));
  if (!timed.some((r) => r.length)) return null;
  const top = nice(Math.max(1, ...timed.flat().map((r) => Number(r.wall_ms) / 1000)), 5);
  const width = 560;
  const used = ENDINGS.filter((e) => timed.flat().some((r) => ending(r) === e.key));
  const svg = new Svg(left + width + 40, 118 + gs.length * 34);
  svg.title(`Every attempt: ${title}`, "One dot per attempt at its wall time, coloured by how it ended. Dots are spread vertically only to separate them.");
  svg.legend(20, 66, used.map((e) => [e.color, e.label]));
  const bottom = 84 + gs.length * 34;
  for (const tick of axis(top, 5)) {
    const x = left + (tick / top) * width;
    svg.line(x, 80, x, bottom, GRID, 1);
    svg.text(x, bottom + 16, compact(tick), 10, "middle", INK2);
  }
  svg.text(left + width / 2, bottom + 33, "Seconds", 10.5, "middle", INK2);
  timed.forEach((rs, i) => {
    const y = 84 + i * 34;
    svg.text(left - 10, y + 20, labels[i], 11, "end", INK);
    rs.forEach((r, k) => {
      // Fixed offsets by position, so the figure is the same on every render
      const dy = ((k * 7) % 5) * 5 - 10;
      svg.dot(left + (Number(r.wall_ms) / 1000 / top) * width, y + 17 + dy, ENDINGS.find((e) => e.key === ending(r))!.color);
    });
  });
  return svg.finish("Every attempt by wall time and ending");
}

interface Scatter {
  title: string;
  x: string;
  y: string;
  data: { name: string; color: string; points: Point[] }[];
  /** Unit of the fitted slope, shown per series. */
  slope?: string;
}
function scatters(title: string, subtitle: string, panels: Scatter[]): string | null {
  const live = panels.filter((p) => p.data.flat().some((d) => d.points.length));
  if (!live.length) return null;
  const left = 70, width = 330, height = 220, gap = 90;
  const svg = new Svg(left + live.length * (width + gap), 100 + height + 62 + Math.max(...live.map((p) => (p.slope ? p.data.length : 0))) * 15);
  svg.title(title, subtitle);
  svg.legend(20, 66, live[0].data.map((d) => [d.color, d.name]));
  live.forEach((p, j) => {
    const x0 = left + j * (width + gap), y0 = 100;
    const all = p.data.flatMap((d) => d.points);
    const xmax = nice(Math.max(1e-9, ...all.map((d) => d[0])), 4);
    const ymax = nice(Math.max(1e-9, ...all.map((d) => d[1])), 4);
    const px = (v: number) => x0 + (v / xmax) * width;
    const py = (v: number) => y0 + height - (Math.min(Math.max(v, 0), ymax) / ymax) * height;
    svg.text(x0, y0 - 10, p.title, 11.5, "start", INK);
    for (const t of axis(ymax, 4)) {
      svg.line(x0, py(t), x0 + width, py(t), GRID, 1);
      svg.text(x0 - 6, py(t) + 3, compact(t), 10, "end", INK2);
    }
    for (const t of axis(xmax, 4)) svg.text(px(t), y0 + height + 15, compact(t), 10, "middle", INK2);
    svg.text(x0 + width / 2, y0 + height + 33, p.x, 10.5, "middle", INK2);
    svg.text(x0, y0 + height + 50, `Vertical: ${p.y}`, 10.5, "start", INK2);
    p.data.forEach((d, i) => {
      d.points.forEach(([a, b]) => svg.dot(px(a), py(b), d.color));
      if (!p.slope) return;
      const line = fit(d.points);
      const xs = d.points.map((q) => q[0]);
      if (line) svg.trace([[px(Math.min(...xs)), py(line.intercept + line.slope * Math.min(...xs))], [px(Math.max(...xs)), py(line.intercept + line.slope * Math.max(...xs))]], d.color, 0.9);
      svg.text(
        x0,
        y0 + height + 66 + i * 15,
        line ? `${d.name}: ${line.slope.toPrecision(3)} ${p.slope}, R² ${line.r2.toFixed(2)}, n=${line.n}` : `${d.name}: too few points for a line (n=${d.points.length})`,
        10,
        "start",
        INK2,
      );
    });
  });
  return svg.finish(title);
}

/** Tools each model called, split by what happened to the call. */
function tools(s: Study, rows: Attempt[], names: string[]): string | null {
  const owner = new Map(rows.map((r) => [r.id, model(r)]));
  const calls = (s.calls ?? []).filter((c) => owner.has(c.run_id));
  if (!calls.length) return null;
  const kinds = [
    { label: "Ran and returned", color: "#2a78d6", is: (c: Row) => isOne(c.ok) },
    { label: "Ran and returned an error", color: "#eb6834", is: (c: Row) => isOne(c.valid) && !isOne(c.ok) },
    { label: "Rejected before running", color: "#6250d6", is: (c: Row) => !isOne(c.valid) },
  ];
  const used = names.filter((m) => calls.some((c) => owner.get(c.run_id) === m));
  const list = groups(calls, (c) => String(c.tool)).sort((a, b) => b[1].length - a[1].length).slice(0, 14).map(([t]) => t);
  const left = Math.max(120, ...list.map((t) => textWidth(t, 11) + 24));
  const width = 190, gap = 60;
  const top = nice(Math.max(1, ...list.flatMap((t) => used.map((m) => calls.filter((c) => c.tool === t && owner.get(c.run_id) === m).length))), 4);
  const svg = new Svg(left + used.length * (width + gap), 122 + list.length * 24 + 40);
  svg.title("Tools the models called", "Count of calls per tool, by what happened to the call. Models that made no call are not shown.");
  svg.legend(20, 66, kinds.map((k) => [k.color, k.label]));
  const bottom = 104 + list.length * 24;
  used.forEach((m, j) => {
    const x0 = left + j * (width + gap);
    svg.text(x0, 94, m, 11.5, "start", INK);
    for (const tick of axis(top, 4)) {
      const x = x0 + (tick / top) * width;
      svg.line(x, 100, x, bottom, GRID, 1);
      svg.text(x, bottom + 15, compact(tick), 10, "middle", INK2);
    }
    list.forEach((t, i) => {
      const y = 104 + i * 24;
      if (j === 0) svg.text(left - 10, y + 14, t, 11, "end", INK2);
      let x = x0;
      for (const k of kinds) {
        const n = calls.filter((c) => c.tool === t && owner.get(c.run_id) === m && k.is(c)).length;
        if (!n) continue;
        const w = (n / top) * width;
        svg.rect(x, y + 2, Math.max(w - 2, 1), 16, k.color);
        x += w;
      }
      const total = calls.filter((c) => c.tool === t && owner.get(c.run_id) === m).length;
      if (total) svg.text(x + 5, y + 14, String(total), 10.5, "start", INK);
    });
  });
  svg.text(left, bottom + 33, "Calls", 10.5, "start", INK2);
  return svg.finish("Tool calls by model and result");
}

/** Descriptive figures for one study. */
export function explore(s: Study, rows: Attempt[], prefix: string, labels: string[], left: number): [string, string][] {
  const gs = groups(rows, condition);
  if (!gs.length) return [];
  const title = `${s.definition.suite?.name ?? s.id} (${s.definition.device ?? "unknown device"})`;
  const names = [...new Set(rows.map(model))].sort();
  const turns = turnsByModel(s, rows);
  const per = (f: (t: Row) => Point | null) => names.map((name, i) => ({ name, color: series(i), points: (turns.get(name) ?? []).map(f).filter((p): p is Point => p !== null) }));
  const fresh = (t: Row) => (num(t.prompt_tokens) === null ? null : num(t.prompt_tokens)! - (num(t.cached_tokens) ?? 0));
  const out: [string, string | null][] = [
    [`${prefix}-attempts.svg`, attempts(gs, labels, left, title)],
    [
      `${prefix}-scaling.svg`,
      scatters(`Time against tokens, per model call: ${title}`, "One dot per model call that returned. The line is an ordinary least-squares fit per model; its slope is under the panel.", [
        { title: "Reading the prompt", x: "Prompt tokens processed in the call", y: "Seconds", slope: "s per token", data: per((t) => (fresh(t) !== null && fresh(t)! > 0 && num(t.prefill_ms) !== null ? [fresh(t)!, t.prefill_ms / 1000] : null)) },
        { title: "Writing the reply", x: "Tokens generated in the call", y: "Seconds", slope: "s per token", data: per((t) => (num(t.generated_tokens) !== null && t.generated_tokens > 0 && num(t.decode_ms) !== null ? [t.generated_tokens, t.decode_ms / 1000] : null)) },
      ]),
    ],
    [
      `${prefix}-prompt-size.svg`,
      scatters(`Prompt size against tools shown: ${title}`, "First model call of each attempt, when nothing is cached. The count includes final_answer.", [
        { title: "Tools shown and prompt length", x: "Tools visible to the model", y: "Prompt tokens", slope: "tokens per tool", data: per((t) => (t.idx === 0 && num(t.visible_tools) !== null && fresh(t) !== null && fresh(t)! > 0 ? [t.visible_tools, fresh(t)!] : null)) },
      ]),
    ],
    [`${prefix}-tools.svg`, tools(s, rows, names)],
  ];
  return out.filter((f): f is [string, string] => f[1] !== null);
}

/** Rank correlations between per-attempt measures, as table rows: pair, scope, rho, n. */
export function relations(s: Study, rows: Attempt[]): (string | number)[][] {
  const threads = Number(s.definition.runtime?.threads) || 1;
  const rate = (r: Attempt) => (num(r.major_faults) !== null && Number(r.wall_ms) > 0 ? Number(r.major_faults) / (Number(r.wall_ms) / 1000) : null);
  const cpu = (r: Attempt) => (Number(r.cpu_time_ms) > 0 && Number(r.wall_ms) > 0 ? (Number(r.cpu_time_ms) / Number(r.wall_ms) / threads) * 100 : null);
  const temp = (r: Attempt) => r.resources?.temperature_c?.mean ?? null;
  const pairs: [string, (r: Attempt) => number | null, (r: Attempt) => number | null][] = [
    ["Page faults per second and CPU use", rate, cpu],
    ["Page faults per second and wall time", rate, (r) => r.wall_ms],
    ["Mean temperature and reply tokens per second", temp, (r) => r.decode_tokens_s],
    ["Mean temperature and CPU use", temp, cpu],
    ["Prompt tokens and wall time", (r) => num(r.prompt_tokens), (r) => r.wall_ms],
    ["Memory peak and page faults per second", (r) => num(r.combined_peak_bytes), rate],
  ];
  const out: (string | number)[][] = [];
  const scopes: [string, Attempt[]][] = [["All models", rows], ...groups(rows, model).sort(([a], [b]) => a.localeCompare(b))];
  for (const [label, x, y] of pairs)
    for (const [scope, rs] of scopes) {
      const points = rs.filter((r) => r.observed).map((r): Point | null => (x(r) !== null && y(r) !== null ? [x(r)!, y(r)!] : null)).filter((p): p is Point => p !== null);
      const rho = spearman(points);
      if (rho !== null) out.push([label, scope, rho.toFixed(2), points.length]);
    }
  return out;
}
