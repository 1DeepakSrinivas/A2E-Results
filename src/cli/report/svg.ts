export const SURFACE = "#fcfcfb";
export const INK = "#0b0b0b";
export const INK2 = "#52514e";
export const GRID = "#e4e3df";
const SERIES = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"];
const RAMP = ["#cde2fb", "#9ec5f4", "#6da7ec", "#3987e5", "#256abf", "#184f95", "#0d366b"];
const FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";

export const series = (i: number) => SERIES[i % SERIES.length];

const f1 = (n: number) => n.toFixed(1);

function escape(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function ramp(v: number): string {
  const clamped = Math.min(Math.max(v, 0), 1);
  return RAMP[Math.min(Math.round(clamped * (RAMP.length - 1)), RAMP.length - 1)];
}

export const onRamp = (v: number) => (v >= 0.45 ? "#ffffff" : INK);

export const textWidth = (s: string, size: number) => [...s].length * size * 0.56;

// Round tick values from 0 to at least max, about n of them
export function ticks(max: number, n: number): number[] {
  const top = max > 0 ? max : 1;
  const raw = top / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const count = Math.ceil(top / step);
  return Array.from({ length: count + 1 }, (_, i) => i * step);
}

export const axis = (max: number, n: number) => ticks(max, n).filter((t) => t <= max * 1.0001);

export const nice = (max: number, n: number) => ticks(max, n).at(-1) ?? 1;

export function compact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${(v / 1e3).toFixed(0)}K`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  if (Math.abs(v - Math.round(v)) < 1e-9) return v.toFixed(0);
  if (a < 1) return v.toFixed(3).replace(/0+$/, "");
  return v.toFixed(1);
}

export class Svg {
  private body = "";

  constructor(
    public w: number,
    public h: number,
  ) {}

  rect(x: number, y: number, w: number, h: number, fill: string) {
    this.body += `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(Math.max(w, 0))}" height="${f1(Math.max(h, 0))}" fill="${fill}"/>`;
  }

  line(x1: number, y1: number, x2: number, y2: number, stroke: string, width: number) {
    this.body += `<line x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}" stroke="${stroke}" stroke-width="${width}"/>`;
  }

  text(x: number, y: number, s: string, size: number, anchor: string, fill: string) {
    this.body += `<text x="${f1(x)}" y="${f1(y)}" font-size="${size}" text-anchor="${anchor}" fill="${fill}">${escape(s)}</text>`;
  }

  textRotated(x: number, y: number, s: string, size: number, degrees: number, fill: string) {
    this.body += `<text x="${f1(x)}" y="${f1(y)}" font-size="${size}" text-anchor="start" fill="${fill}" transform="rotate(${degrees} ${f1(x)} ${f1(y)})">${escape(s)}</text>`;
  }

  circle(x: number, y: number, r: number, fill: string) {
    this.body += `<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" fill="${fill}" stroke="${SURFACE}" stroke-width="2"/>`;
  }

  polyline(points: [number, number][], stroke: string) {
    if (points.length === 1) {
      this.circle(points[0][0], points[0][1], 3, stroke);
      return;
    }
    const pts = points.map(([x, y]) => `${f1(x)},${f1(y)}`).join(" ");
    this.body += `<polyline points="${pts}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  }

  // Thin line with opacity, for many overlaid traces
  trace(points: [number, number][], stroke: string, opacity: number) {
    if (points.length < 2) return;
    const pts = points.map(([x, y]) => `${f1(x)},${f1(y)}`).join(" ");
    this.body += `<polyline points="${pts}" fill="none" stroke="${stroke}" stroke-width="1.5" stroke-opacity="${opacity}" stroke-linejoin="round"/>`;
  }

  dashed(x1: number, y1: number, x2: number, y2: number, stroke: string) {
    this.body += `<line x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}" stroke="${stroke}" stroke-width="1" stroke-dasharray="4 3"/>`;
  }

  dot(x: number, y: number, fill: string) {
    this.body += `<circle cx="${f1(x)}" cy="${f1(y)}" r="4.5" fill="${fill}" fill-opacity="0.75" stroke="${SURFACE}" stroke-width="1.5"/>`;
  }

  // Column with a rounded top and a square base
  column(x: number, base: number, w: number, h: number, fill: string) {
    if (h <= 0) return;
    const r = Math.min(4, h, w / 2);
    const top = base - h;
    this.body += `<path d="M${f1(x)},${f1(base)} L${f1(x)},${f1(top + r)} Q${f1(x)},${f1(top)} ${f1(x + r)},${f1(top)} L${f1(x + w - r)},${f1(top)} Q${f1(x + w)},${f1(top)} ${f1(x + w)},${f1(top + r)} L${f1(x + w)},${f1(base)} Z" fill="${fill}"/>`;
  }

  // Horizontal bar with a rounded right end and a square base
  rowBar(x: number, y: number, w: number, h: number, fill: string, opacity: number) {
    if (w <= 0) return;
    const r = Math.min(4, w, h / 2);
    const end = x + w;
    this.body += `<path d="M${f1(x)},${f1(y)} L${f1(end - r)},${f1(y)} Q${f1(end)},${f1(y)} ${f1(end)},${f1(y + r)} L${f1(end)},${f1(y + h - r)} Q${f1(end)},${f1(y + h)} ${f1(end - r)},${f1(y + h)} L${f1(x)},${f1(y + h)} Z" fill="${fill}" fill-opacity="${opacity}"/>`;
  }

  legend(x: number, y: number, items: [string, string][]): number {
    let cursor = x;
    for (const [color, label] of items) {
      this.rect(cursor, y - 9, 10, 10, color);
      this.text(cursor + 15, y, label, 11, "start", INK2);
      cursor += 15 + textWidth(label, 11) + 16;
    }
    this.w = Math.max(this.w, cursor + 4);
    return cursor;
  }

  title(title: string, subtitle: string) {
    this.text(20, 26, title, 15, "start", INK);
    if (subtitle) this.text(20, 44, subtitle, 11.5, "start", INK2);
    this.w = Math.max(this.w, Math.max(textWidth(title, 15), textWidth(subtitle, 11.5)) + 40);
  }

  finish(title: string): string {
    const w = this.w.toFixed(0);
    const h = this.h.toFixed(0);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${FONT}" role="img" aria-label="${escape(title)}"><title>${escape(title)}</title><rect width="${w}" height="${h}" fill="${SURFACE}"/>${this.body}</svg>\n`;
  }
}
