import { Svg, INK, INK2, GRID, ramp, onRamp, series } from "../report/svg";
import { balanced, buckets, compareTasks, eligible, failed, failureClass, taskRates } from "./metrics";
import type { Row } from "../util";
const FAILURE_COLORS: Record<string, string> = {
    argument_error: "#4e79a7", bad_answer: "#f28e2b", extra_call: "#59a14f",
    no_tool_use: "#edc948", parse_failure: "#b07aa1", repeated_action: "#76b7b2",
    resource_limit: "#9c755f", state_mismatch: "#e15759", tool_error_abandoned: "#303f70",
    wrong_tool: "#af4b13", wrong_args: "#6a8030", missing_call: "#d37295",
    unclassified_failure: "#555555",
};
const failureColor = (cls: string) => FAILURE_COLORS[cls] ?? "#888888";
export function figures(rows: Row[], model: string, context: number): [
    string,
    string
][] {
    const rs = rows.filter(r => r.model === model && r.context === context);
    const variants = [...buckets(rs, r => r.variant)];
    const cats = [...new Set(rs.map(r => String(r.category)))].sort();
    const heat = new Svg(210 + (cats.length + 1) * 100, 112 + variants.length * 32);
    heat.title(`${model}, context ${context}`, "Task means within categories; the final column weights categories equally.");
    [...cats, "Balanced"].forEach((c, i) => heat.text(210 + i * 100 + 45, 76, c, 11, "middle", INK2));
    variants.forEach(([name, x], i) => {
        const t = taskRates(x), y = 92 + i * 32;
        heat.text(20, y + 18, name, 12, "start", INK);
        [...cats.map(c => t.has(c) ? balanced(new Map([[c, t.get(c)!]])) : null), balanced(t)].forEach((v, j) => {
            heat.rect(210 + j * 100, y, 94, 28, v === null ? GRID : ramp(v));
            heat.text(257 + j * 100, y + 19, v === null ? "n/a" : `${(v * 100).toFixed(1)}%`, 12, "middle", v === null ? INK2 : onRamp(v));
        });
    });
    const classes = [...new Set(rows.filter(failed).map(failureClass))].sort();
    const bar = new Svg(960, 114 + variants.length * 32 + classes.length * 18);
    bar.title(`${model}, assigned failures`, "Percent of scored attempts. Unfilled space represents successes; n/a means no scored attempts.");
    [0, 25, 50, 75, 100].forEach(n => bar.text(210 + n * 6, 76, `${n}%`, 11, "middle", INK2));
    variants.forEach(([name, x], i) => {
        const scored = x.filter(eligible), y = 92 + i * 32;
        bar.text(20, y + 17, `${name} (n=${scored.length})`, 12, "start", INK);
        bar.rect(210, y, 600, 22, GRID);
        let left = 210;
        classes.forEach((cls, j) => {
            const n = scored.filter(r => failed(r) && failureClass(r) === cls).length;
            const width = scored.length ? 600 * n / scored.length : 0;
            bar.rect(left, y, width, 22, failureColor(cls));
            left += width;
        });
        if (!scored.length)
            bar.text(830, y + 17, "n/a", 12, "start", INK2);
    });
    classes.forEach((cls, i) => { const y = 112 + variants.length * 32 + i * 18; bar.rect(210, y - 10, 10, 10, failureColor(cls)); bar.text(226, y, cls, 11, "start", INK2); });
    const paired = variants.filter(([v]) => v !== "autonomous").map(([v, x]) => ({ v, ...compareTasks(rs.filter(r => r.variant === "autonomous"), x) }));
    const delta = new Svg(960, 110 + paired.length * 38);
    delta.title(`${model}, change from autonomous`, "Category-balanced difference on shared tasks. Whiskers show the task bootstrap interval.");
    const x = (v: number) => 510 + v * 280;
    [-1, -.5, 0, .5, 1].forEach(v => delta.text(x(v), 76, `${v * 100}`, 11, "middle", INK2));
    delta.line(x(0), 85, x(0), 95 + paired.length * 38, GRID, 1);
    paired.forEach((p, i) => {
        const y = 104 + i * 38;
        delta.text(20, y + 4, `${p.v} (${p.shared} tasks)`, 12, "start", INK);
        if (p.difference === null) {
            delta.text(510, y, "n/a", 12, "middle", INK2);
            return;
        }
        if (p.ci) {
            delta.line(x(p.ci[0]), y, x(p.ci[1]), y, INK2, 2);
        }
        delta.circle(x(p.difference), y, 4, series(0));
        delta.text(830, y + 4, `${(p.difference * 100).toFixed(1)} pp`, 12, "start", INK);
    });
    return [["reliability", heat.finish("Category reliability")], ["failures", bar.finish("Assigned failure composition")], ...(paired.length ? [["variants", delta.finish("Paired variant differences")] as [
                string,
                string
            ]] : [])];
}
