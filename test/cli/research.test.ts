import { describe, expect, test } from "bun:test";
import { balanced, checkRates, compareTasks, interval, resourceStats, selectExamples, taskRates, validate } from "../../src/cli/research/metrics";
import { chooseStudies, generateResearch } from "../../src/cli/research";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "../../src/cli/client";
const row = (id: string, category: string, pass: boolean, extra = {}) => ({ id, case_id: id, study: "s", category, passed: pass, phase: "measured", state: "complete", status: pass ? "success" : "model_failure", model: "m", variant: "autonomous", context: 2048, wall_ms: 100, ...extra });
describe("research metrics", () => {
    test("weights categories then tasks, independently of repeat counts", () => {
        const rows = [row("a", "small", true), row("b", "large", true), ...Array.from({ length: 9 }, (_, i) => row(`c${i}`, "large", false, { case_id: "c" }))];
        expect(balanced(taskRates(rows))).toBe(.75);
        expect(interval(taskRates(rows))).toEqual(interval(taskRates(rows)));
    });
    test("pending, interrupted and infrastructure rows do not count as model outcomes", () => {
        const rows = [row("a", "x", true), row("b", "x", false, { pending: 1 }), row("c", "x", false, { status: "infrastructure_failure" }), row("d", "x", false, { state: "interrupted" })];
        expect(resourceStats(rows).scored).toBe(1);
        expect(balanced(taskRates(rows))).toBe(1);
    });
    test("missing failure timing makes total execution time per success unavailable", () => {
        expect(resourceStats([row("a", "x", true), row("b", "x", false, { wall_ms: null })]).timePerSuccess).toBeNull();
        expect(resourceStats([row("a", "x", false)]).timePerSuccess).toBeNull();
        expect(resourceStats([row("a", "x", true), row("b", "x", false)]).timePerSuccess).toBe(200);
        expect(resourceStats([row("a", "x", true)]).memoryMax).toBeNull();
    });
    test("paired differences exclude unmatched tasks and keep category weighting", () => {
        const c = compareTasks([row("a", "x", false), row("b", "x", true), row("c", "y", true)], [row("a", "x", true), row("b", "x", true), row("d", "y", false)]);
        expect(c.shared).toBe(2);
        expect(c.categories).toBe(1);
        expect(c.difference).toBe(.5);
        expect(c.omittedBaseline).toBe(1);
        expect(c.omittedVariant).toBe(1);
        expect(c.gained).toEqual(["a"]);
    });
    test("check failures count distinct eligible attempts, not individual checks", () => {
        const rows = [row("a", "x", false), row("b", "x", true), row("p", "x", false, { pending: 1 })];
        const checks = [{ run_id: "a", kind: "answer", passed: 0 }, { run_id: "a", kind: "answer", passed: 0 }, { run_id: "b", kind: "answer", passed: 1 }, { run_id: "p", kind: "answer", passed: 0 }];
        expect(checkRates(rows, checks)).toEqual([{ kind: "answer", denominator: 2, failures: 1, rate: .5 }]);
        validate(rows, checks);
    });
    test("examples cover each suite and select median time with stable ties", () => {
        const suites = [{ id: "s", rows: [row("c", "x", false, { wall_ms: 300 }), row("b", "x", false, { wall_ms: 200 }), row("a", "x", false, { wall_ms: 100 })] }, { id: "t", rows: [row("z", "x", false, { wall_ms: null })] }];
        expect(selectExamples(suites).map(r => r.id)).toEqual(["b", "z"]);
    });
    test("study selection rejects ambiguous prefixes", () => {
        expect(() => chooseStudies([{ id: "aa" }, { id: "ab" }], ["a"])).toThrow("exactly one");
    });
    test("generates a read-only report with reconciled artifacts", async () => {
        const dir = await mkdtemp(join(tmpdir(), "research-test-"));
        const rows = [row("a", "x", true), row("b", "x", false, { failure_class: "bad_answer" }), row("ga", "x", true, { case_id: "a", variant: "guided" })];
        const client = { all: async (path: string, params: any = {}) => {
                if (path === "/v1/studies")
                    return [{ id: "s", created_at: "2026-11-12", definition: JSON.stringify({ device: "mac", suite: { name: "test_filesystem" } }) }];
                if (path === "/v1/views/v_run_summary")
                    return rows;
                if (path === "/v1/cases")
                    return rows.filter(r => r.variant === "autonomous").map(r => ({ id: r.case_id, category: "x", definition: JSON.stringify({ scope: { prompt: "Find <x> | [test]" } }) }));
                if (path === "/v1/checks")
                    return [{ run_id: params.run_id, kind: "answer", passed: params.run_id === "a" ? 1 : 0, label: "answer" }];
                return [];
            } } as unknown as Client;
        try {
            const result = await generateResearch(client, { studies: "s", out: dir });
            expect(result.examples).toBe(1);
            const report = await readFile(result.report, "utf8");
            expect(report).toContain("50.0%");
            expect(report).toContain("&lt;x&gt;");
            expect(report).not.toContain("NaN");
            const replay = await generateResearch(undefined, { snapshot: join(dir, "snapshot.json"), out: join(dir, "replay") });
            expect(await readFile(replay.report, "utf8")).toBe(report);
            const metrics = JSON.parse(await readFile(join(dir, "metrics.json"), "utf8"));
            const [autonomous] = metrics.studies[0].conditions.filter((c: any) => c.key.includes("autonomous"));
            expect(autonomous.successes).toBe(1);
            expect(autonomous.failures).toBe(1);
            expect(autonomous.measures).toMatchObject({ seconds_per_success: 0.2, waste_share: 0.5, parse_failure_share: 0 });
            expect(metrics.h1[0]).toMatchObject({ suite: "test_filesystem", test: { variants: [{ variant: "guided", cases: 1 }] } });
            expect(report).toContain("### Preregistered measures");
            expect(report).toContain("## H1: does the harness change the cost of a success?");
            expect(await readFile(join(dir, "plots/suite-1-model-1-reliability.svg"), "utf8")).toContain("50.0%");
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
