import { renderDiagnostics } from "../diagnostics";
import { enrich } from "../diagnostics/data";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "../client";
import { equivalence, judgeAgreement, measures, outcome, type Cost, type Equivalence } from "../outcome";
import { isOne, mean, type Row } from "../util";
import { balanced, buckets, checkRates, compareTasks, condition, eligible, failed, failureClass, interval, label, numeric, resourceStats, selectExamples, taskRates, validate } from "./metrics";
import { figures } from "./plots";
export interface StudyData {
    id: string;
    definition: Row;
    created: string;
    rows: Row[];
    checks: Row[];
    cases: Row[];
    loads: Row[];
}
const SUITES = ["test_filesystem", "test_compute", "test_data_web"];
const esc = (x: unknown) => String(x ?? "n/a").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("|", "&#124;").replaceAll("\n", " ").replaceAll("`", "&#96;").replaceAll("[", "&#91;").replaceAll("]", "&#93;");
const table = (headers: string[], rows: unknown[][]) => `| ${headers.join(" | ")} |\n|${headers.map(() => "---").join("|")}|\n${rows.map(r => `| ${r.map(esc).join(" | ")} |`).join("\n")}\n\n`;
const number = (n: number | null, digits = 1) => n === null ? "n/a" : n.toFixed(digits);
const percent = (n: number | null) => n === null ? "n/a" : `${(n * 100).toFixed(1)}%`;
const seconds = (n: number | null) => n === null ? "n/a" : (n / 1000).toFixed(2);
const ciText = (ci: [
    number,
    number
] | null) => ci ? `${percent(ci[0])} to ${percent(ci[1])}${ci[0] === ci[1] ? " (collapsed)" : ""}` : "n/a";
const short = (x: unknown, n = 220) => { const s = String(x ?? ""); return s.length > n ? s.slice(0, n) + " [shortened]" : s; };
const coverage = (c: Cost, digits = 2) => c.per_success === null ? `n/a (${c.covered}/${c.scored})` : `${c.per_success.toFixed(digits)} (${c.covered}/${c.scored})`;
const mib = (n: number | null) => n === null ? "n/a" : (n / 1048576).toFixed(0);
const withDevice = (s: StudyData) => s.rows.map(r => ({ ...r, device: s.definition.device }));
// H1 per suite, pooled over the devices that ran it; each device stays its own cell
export function suiteTests(data: StudyData[]): { suite: string; test: Equivalence }[] {
    return [...buckets(data, s => String(s.definition.suite?.name ?? s.id))].map(([suite, ss]) => ({ suite, test: equivalence(ss.flatMap(withDevice)) }))
        .filter(x => x.test.variants.length);
}
const ratioText = (x: number | null) => x === null ? "n/a" : x.toFixed(3);
function h1Section(tests: { suite: string; test: Equivalence }[]): string {
    if (!tests.length) return "";
    let out = "## H1: does the harness change the cost of a success?\n\nPreregistered rule: per variant, the geometric mean over cells (device, model, context, category) of the `seconds_per_success` ratio to autonomous on shared cases, with a 90% interval from 2,000 case resamples within cells. Equivalent inside 1/1.10 to 1.10, differs when wholly outside or when the variant never succeeds where autonomous does.\n\n";
    for (const { suite, test } of tests) {
        out += `### ${esc(suite)}\n\nConclusion: **${test.conclusion ?? "n/a"}**.\n\n`;
        out += table(["Variant", "Ratio", "90% interval", "Cells / cases", "Verdict"], test.variants.map(v => [v.variant, ratioText(v.ratio), v.interval ? `${ratioText(v.interval[0])} to ${ratioText(v.interval[1])}` : "n/a", `${v.cells} / ${v.cases}`, v.never_succeeds ? `${v.verdict} (never succeeds where autonomous does)` : v.verdict]));
        const n = test.noise;
        out += n.sufficient === null ? "Noise check: no baseline cell has two repeats with a success, so the margin is unchecked.\n\n"
            : n.sufficient ? `Noise check passed: median SD of log seconds per success over ${n.cells} baseline cells is ${n.median_sd!.toFixed(3)}, under half of ln(1.10).\n\n`
            : `Noise check failed: median SD of log seconds per success over ${n.cells} baseline cells is ${n.median_sd!.toFixed(3)}. At a margin of ${percent(n.margin)} the verdicts are ${n.variants.map(v => `${v.variant} ${v.verdict}`).join(", ")}, so the conclusion is **${n.conclusion}**.\n\n`;
    }
    return out;
}
async function mapLimit<T, U>(xs: T[], fn: (x: T) => Promise<U>): Promise<U[]> {
    const out: U[] = new Array(xs.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(6, xs.length) }, async () => { while (next < xs.length) {
        const i = next++;
        out[i] = await fn(xs[i]);
    } }));
    return out;
}
export function chooseStudies(studies: Row[], ids?: string[]): Row[] {
    if (ids?.length)
        return ids.map(id => { const matches = studies.filter(s => s.id.startsWith(id)); if (matches.length !== 1)
            throw new Error(`Study prefix must identify exactly one study: ${id}`); return matches[0]; }).filter((s, i, all) => all.findIndex(x => x.id === s.id) === i);
    const sorted = [...studies].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || a.id.localeCompare(b.id));
    const selected = SUITES.flatMap(name => { const s = sorted.find(s => { const d = JSON.parse(s.definition); return d.device === "mac" && d.suite?.name === name; }); return s ? [s] : []; });
    if (selected.length !== SUITES.length)
        throw new Error("Expected all three Mac suites; pass explicit comma-separated --studies IDs for a different report");
    const pi = sorted.find(s => ["pi3bplus", "rpi"].includes(JSON.parse(s.definition).device));
    return pi ? [...selected, pi] : selected;
}
export async function generateResearch(client: Client | undefined, options: {
    out?: string;
    studies?: string;
    snapshot?: string;
}) {
    if (options.snapshot) {
        if (options.studies)
            throw new Error("Use either --snapshot or --studies");
        const saved = JSON.parse(await readFile(options.snapshot, "utf8"));
        if (saved.version !== 1 || !Array.isArray(saved.studies) || !Array.isArray(saved.examples))
            throw new Error("Unsupported report snapshot");
        return renderResearch(saved.studies, saved.examples, saved.started, saved.finished, options.out);
    }
    if (!client)
        throw new Error("A read client is required without --snapshot");
    const started = new Date().toISOString();
    const selected = chooseStudies(await client.all("/v1/studies"), options.studies?.split(",").map(s => s.trim()).filter(Boolean));
    const baseData = await mapLimit(selected, async (s): Promise<StudyData> => {
        const [rows, cases, loads] = await Promise.all([
            client.all("/v1/views/v_run_summary", { study: s.id, light: 1 }), client.all("/v1/cases", { study: s.id }), client.all("/v1/model_loads", { study: s.id }),
        ]);
        const checks = (await mapLimit(rows.filter(eligible), r => client.all("/v1/checks", { run_id: r.id }))).flat();
        validate(rows, checks);
        return { id: s.id, definition: JSON.parse(s.definition), created: s.created_at, rows, checks, cases, loads };
    });
    const data = await enrich(client, baseData);
    const main = data.filter(s => s.rows.some(eligible));
    const examples = selectExamples(main);
    const details = await mapLimit(examples, async (r) => ({ run: r, calls: await client.all("/v1/tool_calls", { run_id: r.id }) }));
    return renderResearch(data, details, started, new Date().toISOString(), options.out);
}
export async function renderResearch(data: StudyData[], details: {
    run: Row;
    calls: Row[];
}[], started: string, finished: string, directory?: string) {
    for (const s of data)
        validate(s.rows, s.checks);
    const main = data.filter(s => s.rows.some(eligible)), infrastructure = data.filter(s => !s.rows.some(eligible));
    const out = directory ?? join("reports", `research-${started.replace(/[:.]/g, "-")}`);
    await mkdir(join(out, "plots"), { recursive: true });
    await renderDiagnostics({ version: 1, studies: data, started, finished }, { out: join(out, "diagnostics") });
    let report = "# Small-model tool-task results\n\n";
    report += "[Edge bottleneck report with task completion, memory, temperature and architecture](diagnostics/report.md).\n\nThis report describes recorded failure patterns, reliability, and execution cost. Suite results are presented separately.\n\n";
    report += `Read-only extraction started ${started} and finished ${finished}. API reads are paginated and do not provide a transactional snapshot. Exact study IDs and extracted inputs are retained in snapshot.json.\n\n`;
    report += table(["Suite", "Device", "Tasks scored", "Scored", "Pending", "Excluded / interrupted"], data.map(s => {
        const measured = s.rows.filter(r => r.phase === "measured");
        return [s.definition.suite?.name, s.definition.device, new Set(measured.filter(eligible).map(r => r.case_id)).size, measured.filter(eligible).length, measured.filter(r => outcome(r) === "pending").length, measured.filter(r => ["excluded", "unknown"].includes(outcome(r))).length];
    }));
    report += "## Observed findings\n\n";
    for (const s of main) {
        const failures = s.rows.filter(failed), top = [...buckets(failures, failureClass)].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0];
        report += `- ${esc(s.definition.suite?.name)} has ${failures.length} failures among ${s.rows.filter(eligible).length} scored attempts.${top ? ` The most frequent assigned class is ${esc(top[0])}, with ${top[1].length} attempts.` : ""}\n`;
    }
    report += "\nHeadline success weights categories equally. Repeats are averaged within tasks before tasks are averaged within categories. Assigned failure percentages instead count scored attempts.\n\n";
    const tests = suiteTests(main);
    report += h1Section(tests);
    let appendix = "# Results appendix\n\n";
    for (const [si, s] of main.entries()) {
        const name = s.definition.suite?.name ?? s.id;
        report += `## ${esc(name)}\n\nStudy ${s.id}. Device ${esc(s.definition.device)}. Memory limit ${esc(s.definition.runtime?.memory_limit_mb)} MiB.\n\n`;
        appendix += `## ${esc(name)}\n\n`;
        const groups = [...buckets(s.rows.filter(r => r.phase === "measured"), condition)];
        const categories = [...new Set(s.cases.map(c => c.category))].sort();
        report += "Categories with no scored observations remain unavailable. Headline values cover the categories shown in each row; rows with different coverage should not be ranked directly.\n\n";
        report += table(["Condition", "Success", "95% interval", "Categories", "Tasks", "Scored / pending"], groups.map(([, rs]) => {
            const tasks = taskRates(rs);
            return [label(rs[0]), percent(balanced(tasks)), ciText(interval(tasks)), `${tasks.size}/${categories.length}`, [...tasks.values()].reduce((n, t) => n + t.size, 0), `${rs.filter(eligible).length} / ${rs.filter(r => outcome(r) === "pending").length}`];
        }));
        const panels = new Map<string, string[]>();
        for (const [mi, [, rs]] of [...buckets(s.rows.filter(r => r.phase === "measured"), r => JSON.stringify([r.model, r.context]))].entries()) {
            for (const [kind, svg] of figures(s.rows, rs[0].model, rs[0].context)) {
                const file = `suite-${si + 1}-model-${mi + 1}-${kind}.svg`;
                await writeFile(join(out, "plots", file), svg);
                panels.set(kind, [...(panels.get(kind) ?? []), svg]);
            }
        }
        for (const [kind, svgs] of panels) {
            let height = 0, width = 0;
            const nested = svgs.map(svg => {
                const w = Number(svg.match(/width="(\d+)"/)![1]);
                const h = Number(svg.match(/height="(\d+)"/)![1]);
                const positioned = svg.replace('<svg ', `<svg x="0" y="${height}" `);
                height += h + 12;
                width = Math.max(width, w);
                return positioned;
            });
            const file = `suite-${si + 1}-${kind}.svg`;
            await writeFile(join(out, "plots", file), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#fcfcfb"/>${nested.join("")}</svg>`);
            const image = `![${kind} for ${esc(name)}](plots/${file})\n\n`;
            if (kind === "variants")
                appendix += image;
            else
                report += image;
        }
        report += "### Changes from autonomous execution\n\nDifferences use shared scored tasks and equal category weights. Values are percentage points. Full matched-task counts and intervals are in the appendix.\n\n";
        report += table(["Model / context", "Variant", "Change (pp)", "Shared tasks", "Improved / worsened tasks"], groups.filter(([, rs]) => rs[0].variant !== "autonomous").map(([, rs]) => {
            const r = rs[0], c = compareTasks(s.rows.filter(x => x.model === r.model && x.context === r.context && x.variant === "autonomous"), rs);
            return [`${r.model} / ${r.context}`, r.variant, number(c.difference === null ? null : c.difference * 100), c.shared, `${c.gained.length} / ${c.lost.length}`];
        }));
        const checks = checkRates(s.rows, s.checks);
        report += "### Overlapping failed checks\n\nEach denominator counts scored attempts where that check type was evaluated. An attempt can fail multiple check types.\n\n";
        report += table(["Check type", "Failed / evaluated", "Rate"], checks.slice(0, 6).map(c => [c.kind, `${c.failures}/${c.denominator}`, percent(c.rate)]));
        const checkRuns = new Set(s.checks.map(c => c.run_id));
        report += `${s.rows.filter(eligible).filter(r => !checkRuns.has(r.id)).length} scored attempts have no stored checks.\n\n`;
        report += "### Execution cost and memory\n\nTimes are seconds. Total time per success includes scored failures and requires complete wall-time coverage. Memory values are sampled combined process peaks in MiB.\n\n";
        report += table(["Condition", "Success median / p95 s", "Failure median / p95 s", "Total s / success", "Memory median / p95 MiB"], groups.map(([, rs]) => { const r = resourceStats(rs); return [label(rs[0]), `${seconds(r.successMedian)} / ${seconds(r.successP95)}`, `${seconds(r.failureMedian)} / ${seconds(r.failureP95)}`, seconds(r.timePerSuccess), `${number(r.memoryMedian)} / ${number(r.memoryP95)}`]; }));
        report += "### Preregistered measures\n\nOver scored attempts, failures included. CPU and energy per success use the attempts with a reading, with covered / scored in brackets. Energy is " + (s.rows.some(r => isOne(r.power_modeled)) ? "modeled from CPU usage, not measured" : "the software estimate from the device") + ".\n\n";
        report += table(["Condition", "Success", "s / success", "Waste share", "Parse failure share", "Peak RSS MiB", "CPU s / success", "J / success"], groups.map(([, rs]) => { const m = measures(rs.filter(r => r.phase === "measured")); return [label(rs[0]), percent(m.success_rate), number(m.seconds_per_success, 2), percent(m.waste_share), percent(m.parse_failure_share), mib(m.peak_rss_bytes), coverage(m.cpu_seconds_per_success), m.energy_kind === "mixed" ? "mixed sources, not pooled" : coverage(m.joules_per_success)]; }));
        const agreement = judgeAgreement(s.rows.filter(r => r.phase === "measured" && r.verdict != null), s.checks);
        if (agreement.runs) report += `Judge agreement with the deterministic checks: ${agreement.agree}/${agreement.runs} (${percent(agreement.rate)}). The judge only sees attempts whose checks passed, so this is the share it also passed.\n\n`;
        appendix += table(["Condition", "Passes / scored", "Pooled success", "Milestone mean (coverage)", "Mixed / repeated tasks", "Wall coverage", "Memory coverage / max MiB", "Limit exceeded / reported"], groups.map(([, rs]) => { const r = resourceStats(rs); return [label(rs[0]), `${r.successes}/${r.scored}`, percent(r.scored ? r.successes / r.scored : null), `${percent(r.milestone)} (${r.milestoneCoverage}/${r.scored})`, `${r.mixed}/${r.repeated}`, `${r.wallCoverage}/${r.scored}`, `${r.memoryCoverage}/${r.scored} / ${number(r.memoryMax)}`, `${r.limitExceeded}/${r.limitCoverage}`]; }));
        appendix += "### Category coverage\n\n" + table(["Condition", "Category", "Task mean success", "Scored tasks / configured tasks", "Scored attempts"], groups.flatMap(([, rs]) => categories.map(cat => { const t = taskRates(rs).get(cat); return [label(rs[0]), cat, percent(t ? mean([...t.values()]) : null), `${t?.size ?? 0}/${s.cases.filter(c => c.category === cat).length}`, rs.filter(r => eligible(r) && r.category === cat).length]; })));
        appendix += "### Assigned failure counts\n\n" + table(["Condition", "Class", "Count / scored", "Rate"], groups.flatMap(([, rs]) => [...buckets(rs.filter(failed), failureClass)].map(([cls, fs]) => [label(rs[0]), cls, `${fs.length}/${rs.filter(eligible).length}`, percent(fs.length / rs.filter(eligible).length)])));
        appendix += "### All failed check types\n\n" + table(["Type", "Failed", "Evaluated", "Rate"], checks.map(c => [c.kind, c.failures, c.denominator, percent(c.rate)]));
        appendix += "### Failed checks by condition\n\n" + table(["Condition", "Check", "Failed / evaluated", "Rate"], groups.flatMap(([, rs]) => checkRates(rs, s.checks).map(c => [label(rs[0]), c.kind, `${c.failures}/${c.denominator}`, percent(c.rate)])));
        appendix += "### Paired comparisons\n\nImproved and worsened tasks have higher or lower mean repeat success, respectively. Tasks missing a scored outcome on either side are omitted.\n\n";
        appendix += table(["Condition vs autonomous", "Difference (pp)", "95% interval (pp)", "Shared tasks / categories", "Omitted baseline / variant", "Improved tasks", "Worsened tasks"], groups.filter(([, rs]) => rs[0].variant !== "autonomous").map(([, rs]) => { const r = rs[0]; const b = s.rows.filter(x => x.model === r.model && x.context === r.context && x.variant === "autonomous"); const c = compareTasks(b, rs); return [label(r), number(c.difference === null ? null : c.difference * 100), c.ci ? `${number(c.ci[0] * 100)} to ${number(c.ci[1] * 100)}${c.ci[0] === c.ci[1] ? " (collapsed)" : ""}` : "n/a", `${c.shared}/${c.categories}`, `${c.omittedBaseline}/${c.omittedVariant}`, c.gained.join(", ") || "none", c.lost.join(", ") || "none"]; }));
    }
    report += "## Selected attempts\n\nExamples use the most frequent suite/class combination from each suite, then the largest remaining combinations up to five. Within each combination, selection uses the attempt nearest median wall time, with run ID as the tie-breaker. If all times are missing, run ID determines selection. Examples illustrate recorded outcomes, not their underlying causes.\n\n";
    for (const { run: r, calls } of details) {
        const s = data.find(s => s.id === r.study)!;
        const c = s.cases.find(c => c.id === r.case_id);
        let def: Row = {};
        try {
            def = JSON.parse(c?.definition ?? "{}");
        }
        catch { }
        report += `### ${esc(r.case_id)}\n\n${esc(s.definition.suite?.name)}, ${esc(label(r))}. Run ${esc(r.id)}.\n\n`;
        report += `Task: ${esc(short(def.scope?.prompt ?? def.prompt ?? def.task ?? r.case_id))}\n\nOutcome: ${esc(r.status)}, ${esc(failureClass(r))}. ${esc(short(r.reason))}\n\n`;
        report += `Failed checks: ${esc(s.checks.filter(c => c.run_id === r.id && !isOne(c.passed)).map(c => c.label).join("; ") || "none stored")}.\n\n`;
        report += calls.length ? table(["Turn", "Tool", "Arguments", "Result"], [...calls].sort((a, b) => a.idx - b.idx).slice(0, 5).map(c => [c.turn, c.tool, short(c.arguments, 120), short(c.error || c.output || (isOne(c.ok) ? "ok" : "failed"), 160) + (isOne(c.output_truncated) ? " [stored output truncated]" : "")])) : "No tool calls were recorded.\n\n";
        if (calls.length > 5)
            report += `${calls.length - 5} additional calls omitted from this excerpt.\n\n`;
    }
    report += "## Limitations\n\nThe tasks belong to the recorded benchmark and do not establish performance on unseen workloads. Repeats do not add distinct tasks. Bootstrap intervals describe resampling of observed tasks within categories; singleton categories contribute no resampling variation. Collapsed intervals do not establish certainty about future tasks. Pending judgments can change coverage and results. Sampled memory peaks can miss short spikes.\n\n";
    report += "See [the appendix](appendix.md) for complete tables, measurement coverage, infrastructure outcomes, and environment details.\n";
    appendix += "## Measurement coverage and provenance\n\n";
    for (const s of data) {
        const rs = s.rows.filter(r => r.phase === "measured");
        appendix += `### ${esc(s.definition.suite?.name)} (${esc(s.definition.device)})\n\nStudy ${s.id}, created ${s.created}.\n\n`;
        appendix += table(["Field", "Reported / measured attempts"], ["wall_ms", "prefill_ms", "decode_ms", "cpu_time_ms", "combined_peak_bytes", "milestone_score", "energy_j", "peak_temperature_c"].map(k => [k, `${rs.filter(r => numeric(r[k])).length}/${rs.length}`]));
        appendix += table(["Power scope", "Attempts"], [...buckets(rs, r => r.power_scope || "unavailable")].map(([scope, x]) => [scope, x.length]));
        appendix += table(["Excluded/interrupted reason", "Attempts"], [...buckets(rs.filter(r => ["excluded", "unknown"].includes(outcome(r))), r => r.reason || r.status || r.state)].map(([reason, x]) => [reason, x.length]));
        appendix += table(["Model load", "Model", "Error"], s.loads.filter(l => l.error).map(l => [l.id, l.model, l.error]));
        appendix += "Environment and suite definition:\n\n```json\n" + JSON.stringify(s.definition, null, 2).replaceAll("```", "\\u0060\\u0060\\u0060") + "\n```\n\n";
    }
    appendix += "## Definitions\n\nOnly the latest stored attempt per job is used. Measured, complete attempts are scored unless pending or excluded as infrastructure failures. Resource-limit outcomes remain failures. Missing data is unavailable. Milestone score averages configured checks within an attempt, with forbidden-call and call-limit violations setting it to zero; it is not a uniform amount of work across cases. Repeat consistency compares pass/fail outcomes only. Energy estimates, if present, retain their power scope and are not treated as measurements.\n\nCategory intervals use 2,000 seeded task resamples within categories. Paired intervals resample shared task differences within categories. No cross-suite aggregate is calculated. Complete machine-readable inputs and metric outputs are retained alongside the report.\n";
    await writeFile(join(out, "report.md"), report);
    await writeFile(join(out, "appendix.md"), appendix);
    await writeFile(join(out, "snapshot.json"), JSON.stringify({ version: 1, started, finished, studies: data, examples: details }, null, 2));
    await writeFile(join(out, "metrics.json"), JSON.stringify({
        studies: data.map(s => ({ study: s.id, device: s.definition.device, suite: s.definition.suite?.name, conditions: [...buckets(s.rows.filter(r => r.phase === "measured"), condition)].map(([key, rs]) => ({ key, success: balanced(taskRates(rs)), ci: interval(taskRates(rs)), ...resourceStats(rs), measures: measures(rs) })), checks: checkRates(s.rows, s.checks), judge_agreement: judgeAgreement(s.rows.filter(r => r.phase === "measured" && r.verdict != null), s.checks) })),
        h1: tests,
    }, null, 2));
    return { report: join(out, "report.md"), appendix: join(out, "appendix.md"), studies: data.map(s => s.id), infrastructureStudies: infrastructure.length, examples: details.length };
}
