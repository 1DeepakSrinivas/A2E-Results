import {
  Svg,
  INK,
  INK2,
  GRID,
  series,
  nice,
  axis,
  compact,
  textWidth,
  ramp,
  onRamp,
} from "../report/svg";
import { explore } from "./explore";
import { figures } from "./figures";
import {
  condition,
  conditionLabel,
  groups,
  summarize,
  type Attempt,
  type Study,
} from "./metrics";
export interface VariantChange {
  model: string;
  context: number;
  variant: string;
  baseline: string;
  difference: number | null;
  ci: [number, number] | null;
  shared: number;
}

function attemptTimePlot(
  title: string,
  labels: string[],
  stats: ReturnType<typeof summarize>[],
  left: number,
): string {
  const series = [
    {
      label: "Completed successfully",
      color: "#2166ac",
      ms: (m: ReturnType<typeof summarize>) => m.completion.medianMs,
    },
    {
      label: "Ended in failure",
      color: "#a34b1c",
      ms: (m: ReturnType<typeof summarize>) => m.failureMedianMs,
    },
  ];
  const top = nice(
    Math.max(
      1,
      ...stats.flatMap((m) => series.map((s) => (s.ms(m) ?? 0) / 1000)),
    ),
    5,
  );
  const width = 420;
  const bottom = 82 + labels.length * 48;
  const chart = new Svg(left + width + 320, bottom + 45);
  chart.title(
    `Time to completion or failure: ${title}`,
    "Median seconds among attempts with timing. Excluded attempts are counted in the report table.",
  );
  chart.legend(
    20,
    64,
    series.map((s) => [s.color, s.label]),
  );
  for (const tick of axis(top, 5)) {
    const x = left + (tick / top) * width;
    chart.line(x, 77, x, bottom, GRID, 1);
    chart.text(x, bottom + 18, compact(tick), 10, "middle", INK2);
  }
  stats.forEach((m, i) => {
    const y = 82 + i * 48;
    chart.text(left - 10, y + 18, labels[i], 11, "end", INK);
    series.forEach((s, j) => {
      const ms = s.ms(m);
      const barY = y + j * 17;
      if (ms !== null)
        chart.rowBar(left, barY, (ms / 1000 / top) * width, 12, s.color, 1);
      const missing =
        j === 0 && m.successes === 0
          ? "No passes"
          : j === 1 && m.failures === 0
            ? "No failures"
            : "Timing unavailable";
      chart.text(
        left + width + 10,
        barY + 10,
        `${s.label}: ${ms === null ? missing : `${(ms / 1000).toFixed(2)} s`}`,
        11,
        "start",
        s.color,
      );
    });
  });
  chart.text(left + width / 2, bottom + 37, "Seconds", 11, "middle", INK);
  return chart.finish("Median time to completion or failure");
}

export function plots(
  s: Study,
  rows: Attempt[],
  prefix: string,
  changes: VariantChange[] = [],
): [string, string][] {
  const gs = groups(rows, condition);
  const labels = gs.map(([, rs]) => conditionLabel(rs[0]));
  const left = Math.max(180, ...labels.map((l) => textWidth(l, 11) + 28));
  const output: [string, string][] = [];
  const stats = gs.map(([, rs]) => summarize(rs));
  output.push(...figures(s, rows, prefix, labels, left));
  output.push(...explore(s, rows, prefix, labels, left));
  if (gs.length) {
    const title = `${s.definition.suite?.name ?? s.id} (${s.definition.device ?? "unknown device"})`;
    output.push([
      `${prefix}-completion.svg`,
      attemptTimePlot(title, labels, stats, left),
    ]);
  }
  const comparable = changes.filter((c) => c.difference !== null);
  if (comparable.length) {
    const names = comparable.map(
      (c) => `${c.model} / ${c.variant} / ${c.context}`,
    );
    const labelWidth = Math.max(
      220,
      ...names.map((label) => textWidth(label, 11) + 28),
    );
    const chart = new Svg(labelWidth + 565, 130 + comparable.length * 29);
    chart.title(
      `Change in task success vs ${comparable[0].baseline}`,
      "Shared scored tasks. Dots show percentage-point change. Lines show 95% bootstrap intervals when available.",
    );
    const limit = Math.max(
      0.05,
      ...comparable.flatMap((c) => [
        Math.abs(c.difference!),
        ...(c.ci ?? []).map(Math.abs),
      ]),
    );
    const x = (v: number) => labelWidth + 220 + (v / limit) * 200;
    chart.line(x(0), 66, x(0), 94 + comparable.length * 29, GRID, 1);
    comparable.forEach((c, i) => {
      const y = 79 + i * 29;
      chart.text(labelWidth - 10, y + 4, names[i], 11, "end", INK);
      const color = c.difference! < 0 ? "#a34b1c" : "#2166ac";
      if (c.ci) chart.line(x(c.ci[0]), y, x(c.ci[1]), y, color, 2);
      chart.circle(x(c.difference!), y, 5, color);
      const delta = (c.difference! * 100).toFixed(1);
      chart.text(
        labelWidth + 430,
        y + 4,
        `${c.difference! > 0 ? "+" : ""}${delta} pp, ${c.shared} tasks`,
        11,
        "start",
        INK2,
      );
    });
    for (const v of [-limit, 0, limit])
      chart.text(
        x(v),
        111 + comparable.length * 29,
        `${(v * 100).toFixed(1)} pp`,
        11,
        "middle",
        INK2,
      );
    output.push([
      `${prefix}-variant-changes.svg`,
      chart.finish("Matched variant changes"),
    ]);
  }
  return output;
}
