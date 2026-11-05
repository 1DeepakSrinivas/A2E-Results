import { join } from "node:path";
import * as p from "@clack/prompts";
import type { Client } from "../client";
import { conditionStats, type DeviceSide } from "../compare";
import { exportCsv, runJudge, summaryRows } from "../commands";
import { compareTables, resultsTable, studyRows } from "../format";
import { generate } from "../report";
import { loadReport } from "../report/model";
import { deviceLabel, distinct, filterStudies, listStudies, type StudyFilter, type StudyInfo } from "../studies";
import { summary } from "../summary";
import { isOne, parseJson } from "../util";

class Cancelled extends Error {}

// Returns the answer, or stops the menu when the user cancels the prompt
function answer<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) throw new Cancelled();
  return value as Exclude<T, symbol>;
}

const BACK = "__back__";
const ALL = "__all__";

async function busy<T>(message: string, work: () => Promise<T>): Promise<T> {
  const spinner = p.spinner();
  spinner.start(message);
  try {
    return await work();
  } finally {
    spinner.stop(message);
  }
}

// Offers the values of one study field plus "All"; returns undefined for "All"
async function pickValue(message: string, values: string[], label: (v: string) => string = (v) => v) {
  const options = [{ value: ALL, label: "All" }, ...values.map((v) => ({ value: v, label: label(v) }))];
  const chosen = answer(await p.select({ message, options }));
  return chosen === ALL ? undefined : chosen;
}

async function pickStudy(list: StudyInfo[], message: string): Promise<StudyInfo | undefined> {
  if (!list.length) {
    p.log.warn("No runs match.");
    return undefined;
  }
  const rows = studyRows(list);
  const chosen = answer(
    await p.select({
      message,
      maxItems: 12,
      options: [...list.map((s, i) => ({ value: s.id, label: rows[i] })), { value: BACK, label: "Back" }],
    }),
  );
  return list.find((s) => s.id === chosen);
}

async function pickFilter(list: StudyInfo[]): Promise<StudyFilter> {
  const device = await pickValue("Device", distinct(list, (s) => s.device), deviceLabel);
  const scope = filterStudies(list, { device });
  const suite = await pickValue("Suite", distinct(scope, (s) => s.suite));
  const split = await pickValue("Split", distinct(filterStudies(scope, { suite }), (s) => s.split));
  const model = await pickValue("Model", distinct(filterStudies(scope, { suite, split }), (s) => s.models));
  return { device, suite, split, model };
}

async function overview(client: Client, study: StudyInfo) {
  const result = await busy("Loading results", async () => summary(await summaryRows(client, study.id)));
  console.log(result.groups.length ? `\n${resultsTable(result)}\n` : "No measured attempts.");
}

async function report(client: Client, study: StudyInfo) {
  const out = answer(
    await p.text({ message: "Report folder", initialValue: join("reports", study.id.slice(0, 12)) }),
  );
  const rows = (await summaryRows(client, study.id))
    .filter((r) => r.phase === "measured" && r.state === "complete" && (r.sample_count ?? 0) > 0)
    .sort((a, b) => (b.wall_ms ?? 0) - (a.wall_ms ?? 0))
    .slice(0, 8);
  let run: string | undefined;
  if (rows.length) {
    const chosen = answer(
      await p.select({
        message: "Attempt for the resource timeline",
        options: [
          { value: ALL, label: "Longest attempt" },
          ...rows.map((r) => ({
            value: r.id as string,
            label: `${r.case_id} · ${r.model} · ${r.variant}`,
            hint: `${((r.wall_ms ?? 0) / 1000).toFixed(1)} s`,
          })),
        ],
      }),
    );
    run = chosen === ALL ? undefined : chosen;
  }
  const result = await busy("Writing report", () => generate(client, { study: study.id, out, run }));
  p.note([result.report, ...result.plots.map((name) => join(out, "plots", name))].join("\n"), "Written");
}

async function failures(client: Client, study: StudyInfo) {
  const data = await busy("Loading failed attempts", () => loadReport(client, study.id));
  if (!data.failed.length) {
    p.log.success("No failed attempts.");
    return;
  }
  for (;;) {
    const chosen = answer(
      await p.select({
        message: `Failed attempts (${data.failed.length})`,
        maxItems: 12,
        options: [
          ...data.failed.map((f) => ({
            value: f.id,
            label: `${f.caseId} · ${f.model} · ${f.variant}`,
            hint: f.class || f.status,
          })),
          { value: BACK, label: "Back" },
        ],
      }),
    );
    const f = data.failed.find((x) => x.id === chosen);
    if (!f) return;
    p.note(
      [
        `Status: ${f.status}. Class: ${f.class || "n/a"}. Reason: ${f.reason || "n/a"}.`,
        `Failed checks: ${f.checks.join(", ") || "none recorded"}`,
        `Tool calls: ${f.calls.join(", ") || "none"}`,
      ].join("\n"),
      f.id,
    );
  }
}

async function exportStudy(client: Client, study: StudyInfo) {
  const out = answer(await p.text({ message: "CSV folder", initialValue: "out" }));
  const result = await busy("Exporting", () => exportCsv(client, study.id, out));
  p.note(`${result.file}\n${result.attempts} attempts`, "Written");
}

async function judgeStudy(client: Client, study: StudyInfo, config: string) {
  if (!(await Bun.file(config).exists())) {
    p.log.error(`${config} not found. Copy judge.example.toml to judge.toml and set the model and provider.`);
    return;
  }
  p.log.info(`${study.pending} attempts are waiting for a verdict. Judging sends their text to the model provider and costs money.`);
  if (!answer(await p.confirm({ message: "Run the judge now?", initialValue: false }))) return;
  const calibration = answer(await p.text({ message: "Calibration file (optional)", defaultValue: "" }));
  const result = await busy("Judging", () => runJudge(client, { study: study.id, config, calibration: calibration || undefined }));
  p.note(JSON.stringify(result, null, 2), "Judge");
}

async function actions(client: Client, study: StudyInfo, config: string) {
  for (;;) {
    const action = answer(
      await p.select({
        message: `${study.deviceLabel} · ${study.suite}/${study.split} · ${study.createdAt.slice(0, 10)}`,
        options: [
          { value: "report", label: "Generate report" },
          { value: "overview", label: "Results overview" },
          { value: "failures", label: "Failed attempts" },
          { value: "export", label: "Export CSV" },
          { value: "judge", label: "Judge pending attempts", hint: `${study.pending} waiting` },
          { value: BACK, label: "Back" },
        ],
      }),
    );
    if (action === BACK) return;
    try {
      if (action === "report") await report(client, study);
      else if (action === "overview") await overview(client, study);
      else if (action === "failures") await failures(client, study);
      else if (action === "export") await exportStudy(client, study);
      else await judgeStudy(client, study, config);
    } catch (error) {
      if (error instanceof Cancelled) throw error;
      p.log.error(error instanceof Error ? error.message : String(error));
    }
  }
}

async function compare(client: Client, list: StudyInfo[]) {
  const combos = distinct(list, (s) => (s.suite ? `${s.suite}/${s.split}` : ""));
  const shared = combos.filter((c) => new Set(list.filter((s) => `${s.suite}/${s.split}` === c).map((s) => s.device)).size > 1);
  if (!shared.length) {
    p.log.warn("No suite and split has runs on more than one device.");
    return;
  }
  const combo = answer(await p.select({ message: "Suite and split", options: shared.map((c) => ({ value: c, label: c })) }));
  const latest = new Map<string, StudyInfo>();
  for (const s of list) if (`${s.suite}/${s.split}` === combo && !latest.has(s.device)) latest.set(s.device, s);
  const sides = await busy("Loading both devices", () =>
    Promise.all(
      [...latest.values()].map(async (s): Promise<DeviceSide> => {
        const [rows, detail] = await Promise.all([summaryRows(client, s.id), client.get(`/v1/studies/${s.id}`)]);
        const measured = rows.filter((r) => r.phase === "measured" && r.state === "complete");
        return { device: s.device, study: s.id, stats: conditionStats(measured, parseJson(detail.study.definition) ?? {}) };
      }),
    ),
  );
  p.note([...latest.values()].map((s) => `${s.deviceLabel}: ${s.id.slice(0, 12)} (${s.createdAt.slice(0, 10)})`).join("\n"), "Newest run per device");
  console.log(`\n${compareTables(sides)}\n`);
}

export async function runMenu(client: Client, config: string) {
  p.intro("a2e-results");
  try {
    let list = await busy("Loading runs", () => listStudies(client));
    for (;;) {
      if (!list.length) {
        p.outro("No runs have been uploaded yet.");
        return;
      }
      const choice = answer(
        await p.select({
          message: "Find a run",
          options: [
            { value: "browse", label: "Browse all runs", hint: `${list.length} runs` },
            { value: "filter", label: "Filter by device, suite, split or model" },
            { value: "latest", label: "Newest run on a device" },
            { value: "compare", label: "Compare devices" },
            { value: "quit", label: "Quit" },
          ],
        }),
      );
      if (choice === "quit") break;
      try {
        let study: StudyInfo | undefined;
        if (choice === "browse") study = await pickStudy(list, "Runs, newest first");
        else if (choice === "filter") study = await pickStudy(filterStudies(list, await pickFilter(list)), "Matching runs");
        else if (choice === "latest") {
          const device = await pickValue("Device", distinct(list, (s) => s.device), deviceLabel);
          study = filterStudies(list, { device })[0];
        } else await compare(client, list);
        if (study) {
          await actions(client, study, config);
          list = await listStudies(client);
        }
      } catch (error) {
        if (error instanceof Cancelled) throw error;
        p.log.error(error instanceof Error ? error.message : String(error));
      }
    }
    p.outro("Done");
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error;
    p.cancel("Cancelled");
  }
}
