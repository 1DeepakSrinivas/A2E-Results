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
import {
  avg,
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
  if (gs.length) {
    const title = `${s.definition.suite?.name ?? s.id} (${s.definition.device ?? "unknown device"})`;
    output.push([
      `${prefix}-completion.svg`,
      attemptTimePlot(title, labels, stats, left),
    ]);
  }
  for (const spec of [
    {
      name: "memory",
      title: "Average memory during task execution",
      unit: "MiB",
      get: (m: ReturnType<typeof summarize>) =>
        m.resources.combined_bytes.mean === null
          ? null
          : m.resources.combined_bytes.mean / 1048576,
      note: "Time-weighted within attempts, equal weight across tasks; n = tasks with samples.",
      count: (m: ReturnType<typeof summarize>) =>
        m.resources.combined_bytes.tasks,
    },
    {
      name: "peak-memory",
      title: "Mean sampled peak memory across tasks",
      unit: "MiB",
      get: (m: ReturnType<typeof summarize>) =>
        m.resources.combined_bytes.meanPeak === null
          ? null
          : m.resources.combined_bytes.meanPeak / 1048576,
      note: "Equal task weights; this is mean peak memory, not average memory during execution.",
      count: (m: ReturnType<typeof summarize>) =>
        m.resources.combined_bytes.peakAttempts,
    },
    {
      name: "temperature",
      title: "Average temperature during task execution",
      unit: "degrees C",
      get: (m: ReturnType<typeof summarize>) => m.resources.temperature_c.mean,
      note: "Device sensor during model execution; equal task weights; n = tasks with samples.",
      count: (m: ReturnType<typeof summarize>) =>
        m.resources.temperature_c.tasks,
    },
  ]) {
    const values = stats.map(spec.get);
    if (values.every((v) => v === null)) continue;
    const top = nice(
      Math.max(1, ...values.filter((x): x is number => x !== null)),
      5,
    );
    const svg = new Svg(left + 640, 120 + gs.length * 32);
    svg.title(
      `${spec.title}: ${s.definition.suite?.name ?? s.id} (${s.definition.device ?? "unknown device"})`,
      spec.note,
    );
    for (const tick of axis(top, 5)) {
      const x = left + (tick / top) * 440;
      svg.line(x, 65, x, 75 + gs.length * 32, GRID, 1);
      svg.text(x, 94 + gs.length * 32, tick.toFixed(1), 10, "middle", INK2);
    }
    gs.forEach(([, rs], i) => {
      const y = 70 + i * 32,
        v = values[i];
      svg.text(left - 10, y + 14, labels[i], 11, "end", INK);
      if (v !== null)
        svg.rowBar(
          left,
          y,
          (v / top) * 440,
          18,
          series(
            [...new Set(rows.map((r) => r.model))].sort().indexOf(rs[0].model),
          ),
          1,
        );
      svg.text(
        left + 450,
        y + 14,
        v === null
          ? "unavailable"
          : `${v.toFixed(2)} (n=${spec.count(stats[i])})`,
        11,
        "start",
        INK,
      );
    });
    svg.text(left + 220, 115 + gs.length * 32, spec.unit, 11, "middle", INK);
    output.push([`${prefix}-${spec.name}.svg`, svg.finish(spec.title)]);
  }
  const timing = gs.map(([, rs]) => {
    const timed = rs.filter(
      (r) =>
        r.timingConsistent &&
        r.wall_ms !== null &&
        Object.values(r.components).some((ms) => ms !== null && ms > 0),
    );
    const taskGroups = groups(timed, (r) => r.case_id);
    const total = (r: Attempt) =>
      Object.values(r.components).reduce<number>(
        (sum, ms) => sum + (ms ?? 0),
        0,
      );
    const averageShare = (value: (r: Attempt) => number) =>
      avg(taskGroups.map(([, ts]) => avg(ts.map((r) => value(r) / total(r)))));
    const server = (r: Attempt) => r.components.http_ms!;
    const tools = (r: Attempt) =>
      r.components.tool_ms! + r.components.tool_setup_ms!;
    return {
      timed: timed.length,
      values: [
        averageShare(server),
        averageShare(tools),
        averageShare((r) => Math.max(0, total(r) - server(r) - tools(r))),
      ],
    };
  });
  if (timing.some((r) => r.timed)) {
    const matrix = new Svg(left + 580, 110 + gs.length * 30);
    matrix.title(
      "Where task time goes",
      "Average share of recorded time across tasks with complete timing. Model requests include server-side inference.",
    );
    ["Model requests", "Tools + setup", "Other recorded time"].forEach(
      (label, i) =>
        matrix.text(left + i * 145 + 70, 74, label, 12, "middle", INK),
    );
    timing.forEach((r, i) => {
      const y = 88 + i * 30;
      matrix.text(left - 10, y + 17, labels[i], 11, "end", INK);
      r.values.forEach((v, j) => {
        const x = left + 145 * j;
        matrix.rect(x, y, 140, 26, v === null ? GRID : ramp(v));
        matrix.text(
          x + 70,
          y + 17,
          v === null ? "n/a" : `${(v * 100).toFixed(1)}%`,
          11,
          "middle",
          v === null ? INK2 : onRamp(v),
        );
      });
      matrix.text(
        left + 445,
        y + 17,
        `${r.timed}/${gs[i][1].length} attempts`,
        11,
        "start",
        INK2,
      );
    });
    output.push([
      `${prefix}-bottlenecks.svg`,
      matrix.finish("Bottleneck timing matrix"),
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
  const taskLabels = new Map<string, string>();
  for (const [category, rs] of groups(
    rows,
    (r) => r.category || "uncategorized",
  )) {
    for (const task of [...new Set(rs.map((r) => String(r.case_id)))].sort())
      taskLabels.set(task, `${category} / ${task}`);
  }
  const tasks = [...taskLabels.keys()];
  for (const metric of ["success", "completion"] as const) {
    for (let start = 0; start < tasks.length; start += 25) {
      for (let col = 0; col < gs.length; col += 6) {
        const chunk = tasks.slice(start, start + 25),
          conditions = gs.slice(col, col + 6);
        const cells = chunk.map((task) =>
          conditions.map(([, rs]) => {
            const m = summarize(rs.filter((r) => r.case_id === task));
            if (metric === "success")
              return m.successRate === null ? null : m.successRate * 100;
            return m.completion.medianMs === null
              ? null
              : m.completion.medianMs / 1000;
          }),
        );
        if (cells.every((row) => row.every((v) => v === null))) continue;
        const limit =
          metric === "success"
            ? 100
            : Math.max(
                1,
                ...cells.flat().filter((v): v is number => v !== null),
              );
        const labelWidth = Math.max(
          220,
          ...chunk.map((t) => textWidth(taskLabels.get(t)!, 10) + 20),
        );
        const chart = new Svg(
          labelWidth + conditions.length * 100 + 30,
          150 + chunk.length * 28 + conditions.length * 17,
        );
        chart.title(
          `Task ${metric}: ${s.definition.suite?.name ?? s.id}`,
          `${metric === "success" ? "Percent passed" : "Median successful completion, seconds"}; unavailable cells are gray. Scale is local to this panel.`,
        );
        conditions.forEach(([, rs], j) => {
          const x = labelWidth + j * 100;
          chart.text(x + 50, 73, `C${col + j + 1}`, 11, "middle", INK);
          chart.text(
            x + 50,
            90,
            String(rs[0].variant).slice(0, 14),
            9,
            "middle",
            INK2,
          );
        });
        chunk.forEach((task, i) => {
          const y = 105 + i * 28;
          chart.text(
            labelWidth - 8,
            y + 17,
            taskLabels.get(task)!,
            10,
            "end",
            INK,
          );
          cells[i].forEach((v, j) => {
            const x = labelWidth + j * 100;
            chart.rect(x, y, 96, 25, v === null ? GRID : ramp(v / limit));
            chart.text(
              x + 48,
              y + 17,
              v === null ? "n/a" : v.toFixed(1),
              10,
              "middle",
              v === null ? INK2 : onRamp(v / limit),
            );
          });
        });
        conditions.forEach(([, rs], j) =>
          chart.text(
            20,
            140 + chunk.length * 28 + j * 17,
            `C${col + j + 1}: ${conditionLabel(rs[0])}`,
            10,
            "start",
            INK,
          ),
        );
        output.push([
          `${prefix}-tasks-${metric}-${start / 25 + 1}-${col / 6 + 1}.svg`,
          chart.finish(`Task ${metric} matrix`),
        ]);
      }
    }
  }
  return output;
}
