import { column, isExcluded, isOne, percentile, type Row } from "../util";
import {
  groupLabel, groupRows, manyContexts, modelIndex, rowLabel, type Report,
} from "./model";
import {
  axis, compact, GRID, INK, INK2, nice, onRamp, ramp, series, Svg, textWidth,
} from "./svg";

export const CATEGORIES = [
  "simple", "multiple", "irrelevance", "missing_param", "chain", "recovery", "robustness", "web",
];

const MB = 1_048_576;
const max = (values: number[], start = 0) => values.reduce((a, b) => Math.max(a, b), start);

export function allPlots(r: Report): [string, string][] {
  const plots: [string, string | null][] = [
    ["success_by_model.svg", success(r)],
    ["category_heatmap.svg", heatmap(r)],
    ["failure_classes.svg", failures(r)],
    ["latency.svg", latency(r)],
    ["memory.svg", memory(r)],
    ["resource_timeline.svg", timeline(r)],
    ["tokens_vs_wall.svg", scatter(r)],
  ];
  return plots.filter((p): p is [string, string] => p[1] !== null);
}

const modelLegend = (r: Report): [string, string][] => r.models.map((m, i) => [series(i), m]);

function yGrid(s: Svg, left: number, right: number, top: number, height: number, top_: number, label: (t: number) => string) {
  for (const t of axis(top_, 4)) {
    const y = top + height - (t / top_) * height;
    s.line(left, y, right, y, GRID, 1);
    s.text(left - 8, y + 4, label(t), 11, "end", INK2);
  }
}

export function categoryCounts(r: Report): Map<string, [number, number]> {
  const counts = new Map<string, [number, number]>();
  r.groups.forEach((g, gi) => {
    for (const row of groupRows(g, r.rows)) {
      if (isOne(row.pending) || isExcluded(row)) continue;
      const key = `${row.category ?? ""}\u0000${gi}`;
      const c = counts.get(key) ?? [0, 0];
      c[1]++;
      if (isOne(row.passed)) c[0]++;
      counts.set(key, c);
    }
  });
  return counts;
}

export function failureTotals(rows: Row[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (typeof row.failure_class === "string" && !isExcluded(row)) totals.set(row.failure_class, (totals.get(row.failure_class) ?? 0) + 1);
  }
  return totals;
}

function success(r: Report): string | null {
  const many = manyContexts(r);
  const labels: string[] = [];
  for (const g of r.groups.filter((g) => g.rate !== null)) {
    const l = groupLabel(g, many);
    if (!labels.includes(l)) labels.push(l);
  }
  if (!labels.length) return null;
  const [left, top, height] = [56, 96, 250];
  const slot = Math.max(r.models.length * 28 + 36, 90);
  const width = left + labels.length * slot + 24;
  const s = new Svg(Math.max(width, 560), top + height + 56);
  s.title("Success rate by variant", "Bars show the share of scored attempts that passed; whiskers are the 95% task-bootstrap interval");
  s.legend(20, 62, modelLegend(r));
  yGrid(s, left, width - 16, top, height, 1, (t) => `${(t * 100).toFixed(0)}%`);
  const base = top + height;
  labels.forEach((label, c) => {
    const gx = left + c * slot + 18;
    const inGroup = r.groups.filter((g) => g.rate !== null && groupLabel(g, many) === label);
    inGroup.forEach((g, k) => {
      const x = gx + k * 28;
      const rate = g.rate ?? 0;
      s.column(x, base, 22, rate * height, series(modelIndex(r, g.model)));
      let tip = base - rate * height;
      if (g.ci) {
        const [lo, hi] = g.ci;
        const [ylo, yhi] = [base - lo * height, base - hi * height];
        s.line(x + 11, ylo, x + 11, yhi, INK2, 1);
        s.line(x + 7, ylo, x + 15, ylo, INK2, 1);
        s.line(x + 7, yhi, x + 15, yhi, INK2, 1);
        tip = Math.min(tip, yhi);
      }
      s.text(x + 11, tip - 5, `${(rate * 100).toFixed(0)}%`, 10, "middle", INK);
    });
    s.text(gx + (inGroup.length * 28 - 6) / 2, base + 18, label, 11, "middle", INK2);
  });
  s.line(left, base, width - 16, base, INK2, 1);
  return s.finish("Success rate by variant");
}

function heatmap(r: Report): string | null {
  const many = manyContexts(r);
  const cells = categoryCounts(r);
  const present = CATEGORIES.filter((c) => r.groups.some((_, gi) => cells.has(`${c}\u0000${gi}`)));
  if (!present.length) return null;
  const reach = max(r.groups.map((g) => textWidth(`${g.model} · ${groupLabel(g, many)}`, 11))) * 0.8;
  const [left, top, cw, ch] = [110, 80 + reach, 44, 28];
  const s = new Svg(left + r.groups.length * cw + Math.max(reach, 30), top + present.length * ch + 24);
  s.title("Success rate by category", "Each cell is passes over scored attempts; n/a means no scored attempts");
  r.groups.forEach((g, gi) => {
    const x = left + gi * cw + cw / 2;
    s.textRotated(x - 4, top - 8, `${g.model} · ${groupLabel(g, many)}`, 11, -45, INK2);
  });
  present.forEach((cat, ri) => {
    const y = top + ri * ch;
    s.text(left - 8, y + ch / 2 + 4, cat, 11.5, "end", INK2);
    r.groups.forEach((_, gi) => {
      const x = left + gi * cw;
      const cell = cells.get(`${cat}\u0000${gi}`);
      if (cell && cell[1] > 0) {
        const v = cell[0] / cell[1];
        s.rect(x + 1, y + 1, cw - 2, ch - 2, ramp(v));
        s.text(x + cw / 2, y + ch / 2 + 4, `${(v * 100).toFixed(0)}%`, 10.5, "middle", onRamp(v));
      } else {
        s.rect(x + 1, y + 1, cw - 2, ch - 2, GRID);
        s.text(x + cw / 2, y + ch / 2 + 4, "n/a", 10, "middle", INK2);
      }
    });
  });
  return s.finish("Success rate by category");
}

function failures(r: Report): string | null {
  const totals = failureTotals(r.rows);
  if (!totals.size) return null;
  const ranked = [...totals].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const classes = ranked.slice(0, 7).map(([c]) => c);
  const bucket = (c: string) => {
    const i = classes.indexOf(c);
    return i < 0 ? classes.length : i;
  };
  const counts = r.groups.map((g) => {
    const v = new Array<number>(classes.length + 1).fill(0);
    for (const row of groupRows(g, r.rows)) if (typeof row.failure_class === "string" && !isExcluded(row)) v[bucket(row.failure_class)]++;
    return v;
  });
  const top_ = nice(Math.max(max(counts.map((v) => v.reduce((a, b) => a + b, 0))), 1), 5);
  const left = max(r.groups.map((g) => textWidth(rowLabel(r, g), 11))) + 32;
  const [top, rh, plotW] = [74, 26, 420];
  const s = new Svg(left + plotW + 60, top + r.groups.length * rh + 40);
  s.title("Failure classes", "Failed measured attempts per condition, by the first check or limit that failed");
  const legend: [string, string][] = classes.map((c, i) => [series(i), c]);
  if (counts.some((v) => v[classes.length] > 0)) legend.push(["#898780", "other"]);
  s.legend(20, 62, legend);
  r.groups.forEach((g, gi) => {
    const y = top + gi * rh;
    s.text(left - 8, y + 14, rowLabel(r, g), 11, "end", INK2);
    let x = left;
    counts[gi].forEach((n, ci) => {
      if (n === 0) return;
      const w = (n / top_) * plotW;
      s.rect(x, y + 2, Math.max(w - 2, 1), 16, ci < classes.length ? series(ci) : "#898780");
      if (w >= 26) s.text(x + (w - 2) / 2, y + 14, String(n), 10, "middle", "#ffffff");
      x += w;
    });
  });
  const base = top + r.groups.length * rh + 6;
  s.line(left, top - 4, left, base, INK2, 1);
  for (const t of axis(top_, 5)) s.text(left + (t / top_) * plotW, base + 14, compact(t), 10.5, "middle", INK2);
  return s.finish("Failure classes");
}

function latency(r: Report): string | null {
  const stats = r.groups.map((g) => {
    const w = column(groupRows(g, r.rows).filter(r => isOne(r.passed) && !isOne(r.pending) && !isExcluded(r)), "wall_ms").filter(v => v > 0);
    return [percentile(w, 0.5), percentile(w, 0.95)] as const;
  });
  if (stats.every(([a]) => a === null)) return null;
  const top_ = nice(max(stats.map(([, p]) => p ?? 0)) / 1000, 5);
  const left = max(r.groups.map((g) => textWidth(rowLabel(r, g), 11))) + 32;
  const [top, rh, plotW] = [74, 34, 420];
  const s = new Svg(left + plotW + 90, top + r.groups.length * rh + 40);
  s.title("Successful task completion time", "Median (solid) and 95th percentile (light), seconds; successful attempts only");
  s.legend(20, 62, modelLegend(r));
  r.groups.forEach((g, gi) => {
    const y = top + gi * rh;
    const color = series(modelIndex(r, g.model));
    s.text(left - 8, y + 17, rowLabel(r, g), 11, "end", INK2);
    const [p50, p95] = stats[gi];
    if (p50 !== null && p95 !== null) {
      const [w50, w95] = [(p50 / 1000 / top_) * plotW, (p95 / 1000 / top_) * plotW];
      s.rowBar(left, y + 2, w50, 11, color, 1);
      s.rowBar(left, y + 15, w95, 11, color, 0.4);
      s.text(left + w50 + 6, y + 11, `${compact(p50 / 1000)}s`, 10, "start", INK);
      s.text(left + w95 + 6, y + 24, `${compact(p95 / 1000)}s`, 10, "start", INK2);
    } else {
      s.text(left + 6, y + 17, "n/a", 10.5, "start", INK2);
    }
  });
  const base = top + r.groups.length * rh + 4;
  s.line(left, top - 4, left, base, INK2, 1);
  for (const t of axis(top_, 5)) s.text(left + (t / top_) * plotW, base + 14, compact(t), 10.5, "middle", INK2);
  return s.finish("Wall time per attempt");
}

function memory(r: Report): string | null {
  const peaks = r.models.map((m) => {
    const positive = column(r.rows.filter((x) => x.model === m), "combined_peak_bytes").filter((b) => b > 0);
    return positive.length ? max(positive) / MB : null;
  });
  if (peaks.every((p) => p === null)) return null;
  const limit = r.memoryLimitMb;
  const top_ = nice(max([...peaks.filter((p): p is number => p !== null), ...(limit !== null ? [limit] : [])], 1), 5);
  const left = max(r.models.map((m) => textWidth(m, 11))) + 32;
  const [top, rh, plotW] = [64, 34, 420];
  const s = new Svg(left + plotW + 90, top + r.models.length * rh + 44);
  s.title("Peak memory", "Harness plus inference RSS, highest sample over all measured attempts");
  r.models.forEach((m, i) => {
    const y = top + i * rh;
    s.text(left - 8, y + 17, m, 11, "end", INK2);
    const mb = peaks[i];
    if (mb !== null) {
      const w = (mb / top_) * plotW;
      s.rowBar(left, y + 5, w, 18, series(i), 1);
      s.text(left + w + 6, y + 18, `${mb.toFixed(0)} MB`, 10.5, "start", INK);
    } else {
      s.text(left + 6, y + 18, "n/a", 10.5, "start", INK2);
    }
  });
  const base = top + r.models.length * rh + 4;
  if (limit !== null) {
    const x = left + (limit / top_) * plotW;
    s.line(x, top - 8, x, base, INK, 1);
    s.text(x + 4, top - 12, `limit ${limit.toFixed(0)} MB`, 10.5, "start", INK);
  }
  s.line(left, top - 4, left, base, INK2, 1);
  for (const t of axis(top_, 5)) s.text(left + (t / top_) * plotW, base + 14, compact(t), 10.5, "middle", INK2);
  return s.finish("Peak memory");
}

function timeline(r: Report): string | null {
  const t = r.timeline;
  if (!t) return null;
  const [left, right, width] = [64, 24, 760];
  const plotW = width - left - right;
  const tmax = nice(max(t.seconds), 6);
  const x = (sec: number) => left + (sec / tmax) * plotW;
  const s = new Svg(width, 400);
  s.title("Resources over one run", `Run ${t.runId}: ${t.label}`);
  s.legend(20, 62, [[series(0), "harness RSS"], [series(1), "inference RSS"]]);
  const [top, height] = [80, 130];
  const mmax = nice(max([...t.harnessMb, ...t.inferenceMb, ...(r.memoryLimitMb !== null ? [r.memoryLimitMb] : [])], 1), 4);
  yGrid(s, left, left + plotW, top, height, mmax, (v) => `${compact(v)} MB`);
  const line = (values: number[]): [number, number][] =>
    t.seconds.map((a, i) => [x(a), top + height - (values[i] / mmax) * height]);
  s.polyline(line(t.harnessMb), series(0));
  s.polyline(line(t.inferenceMb), series(1));
  if (r.memoryLimitMb !== null) {
    const y = top + height - (r.memoryLimitMb / mmax) * height;
    s.line(left, y, left + plotW, y, INK, 1);
    s.text(left + plotW, y - 4, `limit ${r.memoryLimitMb.toFixed(0)} MB`, 10.5, "end", INK);
  }
  const [top2, height2] = [250, 90];
  const temps = t.temperatureC.filter((v): v is number => v !== null);
  if (!temps.length) {
    s.text(left, top2 + 40, "Temperature: n/a (no thermal sensor on this device)", 11.5, "start", INK2);
  } else {
    const lo = Math.floor(Math.min(...temps));
    const hi0 = Math.max(Math.ceil(Math.max(...temps)), lo + 1);
    const hi = lo + nice(hi0 - lo, 3);
    for (const v of axis(hi - lo, 3)) {
      const y = top2 + height2 - (v / (hi - lo)) * height2;
      s.line(left, y, left + plotW, y, GRID, 1);
      s.text(left - 8, y + 4, `${(lo + v).toFixed(0)} °C`, 11, "end", INK2);
    }
    const points: [number, number][] = [];
    t.seconds.forEach((a, i) => {
      const b = t.temperatureC[i];
      if (b !== null) points.push([x(a), top2 + height2 - ((b - lo) / (hi - lo)) * height2]);
    });
    s.polyline(points, series(1));
  }
  const base = top2 + height2 + 6;
  s.line(left, base, left + plotW, base, INK2, 1);
  for (const v of axis(tmax, 6)) s.text(x(v), base + 14, compact(v), 10.5, "middle", INK2);
  s.text(left + plotW / 2, base + 32, "seconds", 11, "middle", INK2);
  return s.finish("Resources over one run");
}

function scatter(r: Report): string | null {
  const points = r.rows.flatMap((row) =>
    typeof row.generated_tokens === "number" && typeof row.wall_ms === "number"
      ? [[row.generated_tokens, row.wall_ms / 1000, modelIndex(r, row.model ?? "")] as const]
      : []);
  if (points.length < 2) return null;
  const xm = nice(max(points.map((p) => p[0])), 5);
  const ym = nice(max(points.map((p) => p[1])), 4);
  const [left, top, w, h] = [64, 74, 640, 300];
  const s = new Svg(left + w + 30, top + h + 54);
  s.title("Tokens against wall time", "Each dot is one measured attempt");
  s.legend(20, 62, modelLegend(r));
  yGrid(s, left, left + w, top, h, ym, (v) => `${compact(v)}s`);
  for (const t of axis(xm, 5)) s.text(left + (t / xm) * w, top + h + 16, compact(t), 10.5, "middle", INK2);
  s.line(left, top + h, left + w, top + h, INK2, 1);
  s.text(left + w / 2, top + h + 36, "generated tokens", 11, "middle", INK2);
  for (const [gx, wall, m] of points) s.circle(left + (gx / xm) * w, top + h - (wall / ym) * h, 4, series(m));
  return s.finish("Tokens against wall time");
}
