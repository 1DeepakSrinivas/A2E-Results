import { modelIndex, type Report } from "./model";
import { axis, compact, GRID, INK, INK2, nice, series, Svg } from "./svg";

const max = (values: number[], start = 0) => values.reduce((a, b) => Math.max(a, b), start);

const modelLegend = (r: Report): [string, string][] => r.models.map((m, i) => [series(i), m]);

function yGrid(s: Svg, left: number, right: number, top: number, height: number, top_: number, label: (t: number) => string) {
  for (const t of axis(top_, 4)) {
    const y = top + height - (t / top_) * height;
    s.line(left, y, right, y, GRID, 1);
    s.text(left - 8, y + 4, label(t), 11, "end", INK2);
  }
}

export function resourceTimeline(r: Report): string | null {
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
