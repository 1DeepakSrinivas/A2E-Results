# a2e-results

This repository holds the results database for A2E and the tools that read from it. The A2E runner sends every result to a Cloudflare D1 database through a small Worker. The tools here read those results to judge them with a language model, export them, and write reports.

## Layout

This is one project with one `package.json` and one `.env`. The Worker runs on Cloudflare and the command line tool runs on your computer, so they are two programs in one folder.

- `src/worker/` is the Cloudflare Worker. It checks and stores what the runner sends, and it serves the data to the tools. `migrations/` holds the D1 schema and `wrangler.jsonc` is its configuration.
- `src/cli/` is the `a2e-results` command line tool. It has the judge, the results summary, the CSV export, the report with plots, and a one-time import of an old local database. `rubrics/` holds the judge rubrics.
- `docs/API.md` describes the Worker API that the A2E runner follows.

Run `bun install` in this folder once. Run every command from this folder.

## Settings

Copy `.env.example` to `.env` and fill it in. This is the only settings file. Wrangler, the command line tool and the tests all read it. A variable that is already set in your shell wins over the file.

To point the tools at a Worker running on your computer, set `WORKER_URL=http://localhost:8787` in your shell for that command.

The A2E runner can read `WORKER_URL` and `WRITE_TOKEN` from this same file. See `A2E_RESULTS_ENV` in the A2E `.env.example`.

## Set up the Worker

1. Create the database with `bunx wrangler d1 create a2e-results` and put the returned id in `wrangler.jsonc`.
2. Apply the schema with `bun run migrate:remote`.
3. Set the two secrets with `bunx wrangler secret put WRITE_TOKEN` and `bunx wrangler secret put READ_TOKEN`. Use two different long random values, and put the same values in `.env`.
4. Deploy with `bun run deploy`.

For local work, run `bun run migrate:local` and then `bun run dev`.

## Use the tools

Run `bun run cli` with no command to open the menu. The first step is to find a run. You can browse all runs, filter by device, suite, split or model, jump to the newest run on a device, or compare devices side by side. After you pick a run you can generate its report, see its results, look at its failed attempts, export a CSV, or judge the attempts that wait for a verdict. Judging asks you to confirm first because it spends money.

The same things work as commands, which is useful in scripts:

```
bun run cli runs --device rpi        # list runs (--suite, --split, --model, --json)
bun run cli results                  # success summary per condition
bun run cli export --out out         # one CSV row per attempt
bun run cli report                   # report.md and plots for the newest study
bun run cli judge                    # judge attempts that wait for a score
bun run cli import --db PATH         # one-time import of a local native.sqlite3
```

Every command takes `--study` with the first characters of a study id, or `--device` (`rpi` or `mac`) to use the newest run on that device. Without either, `results` and `export` cover every run and `report` uses the newest one.

## The judge

The judge sends each packet to OpenRouter through the Anthropic SDK. Copy `judge.example.toml` to `judge.toml` and set `model` and `provider`. The rubrics are in `rubrics`. The judge needs `OPENROUTER_API_KEY`.

Run `bun run cli judge-probe` once before the first real run. It sends one small packet through each of the three ways of asking for structured output (`output_config`, `tool` and `text`) and prints what each returned. Set `structured` in `judge.toml` to the first one that works for your model.

A judgment counts as provisional until you pass `--calibration FILE`, which holds human-scored examples and a named reviewer. The verdict is worked out in code from the scores, not by the model.

## Tests

- `bun run test` runs everything. The Worker tests run against a local D1 and the command line tests cover the judge, rubric, packet, bootstrap and report code.
- `bun run typecheck` checks both programs.

## Research report

Run `bun run cli research-report --out reports/research` to generate one descriptive report with separate sections for the latest Mac filesystem, compute, and data/web studies. The newest Pi study is included; studies without scored model outcomes appear only in the coverage and infrastructure appendix. Pass `--studies ID,ID,...` to pin an explicit set of studies. Ambiguous prefixes are rejected.

The command uses GET requests only. It writes `report.md`, `appendix.md`, SVG figures, `metrics.json`, and `snapshot.json`. The snapshot records exact study IDs, the extraction window, and inputs used by the report. API reads do not provide a transactional snapshot. Stored task definitions and selected tool outputs are included, so review the exported files before sharing them.

Success gives equal weight to categories, then tasks within categories, with repeats averaged first. Failure composition counts scored attempts. Paired variant comparisons use shared tasks. Missing resource values remain unavailable, and execution time per success requires complete timing coverage. The appendix documents coverage, exclusions, intervals, and example selection. The existing single-study `report` command is unchanged.

To regenerate the report without contacting the API, run `bun run cli research-report --snapshot reports/research/snapshot.json --out reports/research-rebuilt`. The original extraction timestamps are preserved.
