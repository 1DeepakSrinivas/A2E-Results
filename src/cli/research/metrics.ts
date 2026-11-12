import { isExcluded, isOne, mean, percentile, type Row } from "../util";
export const numeric = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const measured = (r: Row) => r.phase === "measured";
export const eligible = (r: Row) => measured(r) && r.state === "complete" && !isExcluded(r) && !isOne(r.pending);
export const failed = (r: Row) => eligible(r) && !isOne(r.passed);
export const failureClass = (r: Row): string => r.failure_class || "unclassified_failure";
export const condition = (r: Row): string => JSON.stringify([r.model, r.context, r.variant]);
export const label = (r: Row): string => `${r.model} / ${r.variant} / ${r.context}`;
export function buckets<T>(items: T[], key: (x: T) => string): Map<string, T[]> {
    const out = new Map<string, T[]>();
    for (const x of items) {
        const k = key(x);
        out.set(k, [...(out.get(k) ?? []), x]);
    }
    return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
}
export type Tasks = Map<string, Map<string, number>>;
export function taskRates(rows: Row[]): Tasks {
    return new Map([...buckets(rows.filter(eligible), r => r.category)].map(([cat, rs]) => [cat,
        new Map([...buckets(rs, r => r.case_id)].map(([id, repeats]) => [id, mean(repeats.map(r => isOne(r.passed) ? 1 : 0))!])),
    ]));
}
export const balanced = (tasks: Tasks): number | null => mean([...tasks.values()].map(t => mean([...t.values()])!));
// Resample tasks within categories, preserving each task's averaged repeats.
export function interval(tasks: Tasks): [
    number,
    number
] | null {
    if (![...tasks.values()].some(t => t.size > 1))
        return null;
    let seed = 42;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const draws: number[] = [];
    for (let i = 0; i < 2000; i++) {
        draws.push(mean([...tasks.values()].map(t => {
            const v = [...t.values()];
            return mean(v.map(() => v[Math.floor(random() * v.length)]))!;
        }))!);
    }
    return [percentile(draws, .025)!, percentile(draws, .975)!];
}
export function resourceStats(rows: Row[]) {
    const rs = rows.filter(eligible);
    const success = rs.filter(r => isOne(r.passed));
    const failure = rs.filter(r => !isOne(r.passed));
    const values = (xs: Row[], key: string) => xs.map(r => r[key]).filter(numeric);
    const wall = values(rs, "wall_ms");
    const peaks = values(rs, "combined_peak_bytes").filter(n => n > 0).map(n => n / 1048576);
    const limits = values(rs, "memory_exceeded");
    const repeats = [...buckets(rs, r => JSON.stringify([r.category, r.case_id])).values()].filter(x => x.length > 1);
    return {
        scored: rs.length, successes: success.length, failures: failure.length,
        successMedian: percentile(values(success, "wall_ms"), .5), successP95: percentile(values(success, "wall_ms"), .95),
        failureMedian: percentile(values(failure, "wall_ms"), .5), failureP95: percentile(values(failure, "wall_ms"), .95),
        wallCoverage: wall.length,
        timePerSuccess: success.length && wall.length === rs.length ? wall.reduce((a, b) => a + b, 0) / success.length : null,
        memoryMedian: percentile(peaks, .5), memoryP95: percentile(peaks, .95), memoryMax: peaks.length ? Math.max(...peaks) : null,
        memoryCoverage: peaks.length, limitCoverage: limits.length, limitExceeded: limits.filter(isOne).length,
        repeated: repeats.length, mixed: repeats.filter(x => new Set(x.map(r => isOne(r.passed))).size > 1).length,
        milestone: mean(values(rs, "milestone_score")), milestoneCoverage: values(rs, "milestone_score").length,
    };
}
export function compareTasks(baseline: Row[], variant: Row[]) {
    const a = taskRates(baseline), b = taskRates(variant), differences: Tasks = new Map();
    const gained: string[] = [], lost: string[] = [];
    for (const [cat, tasks] of a) {
        const matched = new Map<string, number>();
        for (const [id, rate] of tasks) {
            const other = b.get(cat)?.get(id);
            if (other === undefined)
                continue;
            matched.set(id, other - rate);
            if (other > rate)
                gained.push(id);
            if (other < rate)
                lost.push(id);
        }
        if (matched.size)
            differences.set(cat, matched);
    }
    const count = (t: Tasks) => [...t.values()].reduce((n, x) => n + x.size, 0);
    const shared = count(differences);
    return { difference: balanced(differences), ci: interval(differences), shared, categories: differences.size,
        omittedBaseline: count(a) - shared, omittedVariant: count(b) - shared, gained, lost };
}
export function checkRates(rows: Row[], checks: Row[]) {
    const ids = new Set(rows.filter(eligible).map(r => r.id));
    return [...buckets(checks.filter(c => ids.has(c.run_id)), c => c.kind)].map(([kind, cs]) => {
        const denominator = new Set(cs.map(c => c.run_id)).size;
        const failures = new Set(cs.filter(c => !isOne(c.passed)).map(c => c.run_id)).size;
        return { kind, denominator, failures, rate: failures / denominator };
    }).sort((a, b) => b.failures - a.failures || a.kind.localeCompare(b.kind));
}
export function selectExamples(suites: {
    id: string;
    rows: Row[];
}[], limit = 5): Row[] {
    const groups = suites.flatMap(s => [...buckets(s.rows.filter(failed), failureClass)].map(([cls, rows]) => ({ suite: s.id, cls, rows })));
    groups.sort((a, b) => b.rows.length - a.rows.length || a.suite.localeCompare(b.suite) || a.cls.localeCompare(b.cls));
    const chosen: typeof groups = [];
    for (const suite of suites) {
        const g = groups.find(g => g.suite === suite.id);
        if (g)
            chosen.push(g);
    }
    for (const g of groups)
        if (chosen.length < limit && !chosen.includes(g))
            chosen.push(g);
    return chosen.slice(0, limit).map(g => {
        const timed = g.rows.filter(r => numeric(r.wall_ms));
        const median = percentile(timed.map(r => r.wall_ms), .5)!;
        return [...(timed.length ? timed : g.rows)].sort((a, b) => (timed.length ? Math.abs(a.wall_ms - median) - Math.abs(b.wall_ms - median) : 0) || a.id.localeCompare(b.id))[0];
    });
}
export function validate(rows: Row[], checks: Row[]) {
    const scored = rows.filter(eligible), failures = scored.filter(failed);
    const assigned = [...buckets(failures, failureClass).values()].reduce((n, x) => n + x.length, 0);
    if (scored.filter(r => isOne(r.passed)).length + assigned !== scored.length)
        throw new Error("Outcome counts do not reconcile");
    if (checkRates(rows, checks).some(c => c.failures > c.denominator))
        throw new Error("Invalid check denominator");
}
