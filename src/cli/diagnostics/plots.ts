import {
  Svg,
  INK,
  INK2,
  GRID,
  series,
  nice,
  axis,
  textWidth,
  ramp,
  onRamp,
} from "../report/svg";
import {
  conditionLabel,
  groups,
  summarize,
  type Attempt,
  type Study,
} from "./metrics";
export function plots(
  s: Study,
  rows: Attempt[],
  prefix: string,
): [string, string][] {
  const gs = groups(rows, (r) =>
    JSON.stringify([r.model, r.variant, r.context, r.mode]),
  );
  const labels = gs.map(([, rs]) => conditionLabel(rs[0]));
  const left = Math.max(180, ...labels.map((l) => textWidth(l, 11) + 28));
  const output: [string, string][] = [];
  for (const spec of [
    {
      name: "completion",
      title: "Time to task completion",
      unit: "seconds",
      get: (m: ReturnType<typeof summarize>) =>
        m.completion.medianMs === null ? null : m.completion.medianMs / 1000,
      note: "Median of successful attempts only; n = timed successes. Failures are reported separately.",
      count: (m: ReturnType<typeof summarize>) => m.completion.timed,
    },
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
    const stats = gs.map(([, rs]) => summarize(rs)),
      values = stats.map(spec.get);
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
  // Separate panels keep long model names and suite labels readable in print.
  for (let i = 0; i < gs.length; i++) {
    const [, rs] = gs[i],
      m = summarize(rs),
      svg = new Svg(850, 390);
    svg.title(
      `Completion by deadline: ${conditionLabel(rs[0])}`,
      "Equal task weights; scored tasks only. Timed successful attempts count toward completion.",
    );
    const points: [number, number][] = [];
    for (const tick of [0, 0.25, 0.5, 0.75, 1]) {
      const y = 325 - tick * 240;
      svg.line(65, y, 810, y, GRID, 1);
      svg.text(55, y + 4, `${tick * 100}%`, 10, "end", INK2);
    }
    m.deadline.forEach((d, j) => {
      const x = 65 + (j * 745) / (m.deadline.length - 1);
      svg.text(x, 350, String(d.seconds), 10, "middle", INK2);
      if (d.rate !== null) points.push([x, 325 - d.rate * 240]);
    });
    svg.polyline(points, series(i));
    svg.text(
      440,
      375,
      "Deadline in seconds (discrete thresholds)",
      11,
      "middle",
      INK,
    );
    output.push([
      `${prefix}-condition-${i + 1}-deadlines.svg`,
      svg.finish("Task completion by deadline"),
    ]);
  }
  const samplesByRun = new Map(groups(s.samples ?? [], (r) => r.run_id));
  gs.forEach(([, rs], i) => {
    const chosen = [...rs]
      .filter((r) => r.observed && samplesByRun.has(r.id))
      .sort((a, b) => b.wall_ms! - a.wall_ms!)[0];
    if (!chosen) return;
    const samples = [...(samplesByRun.get(chosen.id) ?? [])]
      .filter(
        (s) =>
          Number.isFinite(s.t_ms) && s.t_ms >= 0 && s.t_ms <= chosen.wall_ms!,
      )
      .sort((a, b) => a.t_ms - b.t_ms);
    const svg = new Svg(1000, 560),
      gap = Math.max(1000, (s.definition.runtime?.sample_ms ?? 500) * 3);
    svg.title(
      `Resource timeline: ${conditionLabel(chosen)}`,
      `Longest observed task with samples: ${chosen.case_id}; ${chosen.id}`,
    );
    for (const [panel, key] of ["memory", "temperature"].entries()) {
      const top = panel === 0 ? 85 : 325,
        h = 160;
      const ys = samples.map((s) =>
        key === "temperature"
          ? s.temperature_c
          : s.harness_bytes > 0 && s.inference_bytes > 0
            ? (s.harness_bytes + s.inference_bytes) / 1048576
            : null,
      );
      const limit = nice(
        Math.max(
          1,
          ...ys.filter(
            (v): v is number => typeof v === "number" && Number.isFinite(v),
          ),
        ),
        4,
      );
      for (const tick of axis(limit, 4)) {
        const y = top + h - (tick / limit) * h;
        svg.line(70, y, 950, y, GRID, 1);
        svg.text(60, y + 3, tick.toFixed(1), 10, "end", INK2);
      }
      svg.text(
        70,
        top - 14,
        key === "memory"
          ? "Combined process RSS (MiB)"
          : "Device temperature (C)",
        11,
        "start",
        INK,
      );
      let segment: [number, number][] = [];
      samples.forEach((sample, j) => {
        const v = ys[j];
        if (
          typeof v !== "number" ||
          !Number.isFinite(v) ||
          (j > 0 && sample.t_ms - samples[j - 1].t_ms > gap)
        ) {
          if (segment.length) svg.polyline(segment, series(panel));
          segment = [];
        }
        if (typeof v === "number" && Number.isFinite(v))
          segment.push([
            70 + (sample.t_ms / chosen.wall_ms!) * 880,
            top + h - (v / limit) * h,
          ]);
      });
      if (segment.length) svg.polyline(segment, series(panel));
      if (!ys.some((v) => typeof v === "number" && Number.isFinite(v)))
        svg.text(350, top + 80, "No recorded measurements", 12, "start", INK2);
      for (const f of [0, 0.25, 0.5, 0.75, 1])
        svg.text(
          70 + f * 880,
          top + h + 20,
          ((chosen.wall_ms! * f) / 1000).toFixed(1),
          10,
          "middle",
          INK2,
        );
    }
    svg.text(
      510,
      545,
      "Seconds since attempt start; gaps remain unconnected",
      11,
      "middle",
      INK,
    );
    output.push([
      `${prefix}-condition-${i + 1}-resources.svg`,
      svg.finish("Resource timeline"),
    ]);
  });
  const componentKeys = [
    "http_ms",
    "template_ms",
    "tokenize_ms",
    "parse_ms",
    "validate_ms",
    "tool_ms",
    "tool_setup_ms",
    "harness_other_ms",
  ];
  const componentRows = gs.map(([, rs]) =>
    summarize(rs.filter((r) => r.timingConsistent)),
  );
  const timingTop = nice(
    Math.max(
      1,
      ...componentRows.map((m) =>
        componentKeys.reduce(
          (n, k) => n + (m.components[k]?.meanMs ?? 0) / 1000,
          0,
        ),
      ),
    ),
    5,
  );
  const timing = new Svg(left + 700, 140 + gs.length * 32);
  timing.title(
    "Where task time is spent",
    "Only attempts with complete, reconciling components. HTTP includes inference; no double counting.",
  );
  timing.legend(
    20,
    65,
    componentKeys.map((k, i) => [series(i), k.replace("_ms", "")]),
  );
  gs.forEach(([, rs], i) => {
    const y = 90 + i * 32;
    let x = left;
    timing.text(left - 10, y + 13, labels[i], 11, "end", INK);
    componentKeys.forEach((k, j) => {
      const v = componentRows[i].components[k]?.meanMs;
      if (v != null) {
        const w = (v / 1000 / timingTop) * 440;
        timing.rect(x, y, w, 18, series(j));
        x += w;
      }
    });
    timing.text(
      left + 450,
      y + 13,
      `n=${rs.filter((r) => r.timingConsistent).length}/${rs.length}`,
      11,
      "start",
      INK,
    );
  });
  for (const t of axis(timingTop, 5))
    timing.text(
      left + (t / timingTop) * 440,
      120 + gs.length * 32,
      `${t.toFixed(1)}s`,
      10,
      "middle",
      INK2,
    );
  output.push([
    `${prefix}-timing.svg`,
    timing.finish("Task timing components"),
  ]);
  const tasks = [...new Set(rows.map((r) => String(r.case_id)))].sort();
  for (const metric of [
    "success",
    "completion",
    "memory",
    "temperature",
  ] as const) {
    for (let start = 0; start < tasks.length; start += 25) {
      for (let col = 0; col < gs.length; col += 6) {
        const chunk = tasks.slice(start, start + 25),
          conditions = gs.slice(col, col + 6);
        const cells = chunk.map((task) =>
          conditions.map(([, rs]) => {
            const m = summarize(rs.filter((r) => r.case_id === task));
            if (metric === "success")
              return m.successRate === null ? null : m.successRate * 100;
            if (metric === "completion")
              return m.completion.medianMs === null
                ? null
                : m.completion.medianMs / 1000;
            if (metric === "memory")
              return m.resources.combined_bytes.mean === null
                ? null
                : m.resources.combined_bytes.mean / 1048576;
            return m.resources.temperature_c.mean;
          }),
        );
        const limit =
          metric === "success"
            ? 100
            : Math.max(
                1,
                ...cells.flat().filter((v): v is number => v !== null),
              );
        const labelWidth = Math.max(
          220,
          ...chunk.map((t) => textWidth(t, 10) + 20),
        );
        const chart = new Svg(
          labelWidth + conditions.length * 100 + 30,
          150 + chunk.length * 28 + conditions.length * 17,
        );
        chart.title(
          `Task ${metric}: ${s.definition.suite?.name ?? s.id}`,
          `${metric === "success" ? "Percent passed" : metric === "completion" ? "Median successful completion, seconds" : metric === "memory" ? "Time-average combined RSS, MiB" : "Time-average device temperature, C"}; unavailable cells are gray. Scale is local to this panel.`,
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
          chart.text(labelWidth - 8, y + 17, task, 10, "end", INK);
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
