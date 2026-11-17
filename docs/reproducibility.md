# Reproducibility

## What is deterministic

- Bootstrap intervals use fixed seeds (42) in `src/cli/stats.ts` and `src/cli/research/metrics.ts`. The code has no `Math.random`.
- Figure jitter depends on position, not on random numbers.
- Replaying a `snapshot.json` rebuilds the same tables and figures from the same records.

## What is not

| Source | Effect | Where |
|---|---|---|
| Live reads | Pagination is not transactional, so data written during a read can shift results. | `src/cli/client.ts` |
| Judge sampling | `temperature` is unset by default, so the provider default applies. `seed` is not supported, and a retry draws a new sample. | `src/cli/llm.ts`, `src/cli/config.ts`, `src/cli/judge.ts` |
| Judge cache | Unscored judgments add a clock value to the cache key, so they are never cache hits. | `src/cli/judge.ts` |
| Environment overrides | `A2E_JUDGE_MODEL` and `A2E_JUDGE_PROVIDER` replace `judge.toml` silently. | `src/cli/config.ts` |
| Provider drift | The same model id can change behind a provider. | OpenRouter |
| Timestamps | `research-report` default folder, `snapshot.json` times and report text. | `src/cli/research/index.ts` |
| Median rule | Two rules are in use, so medians of an even count differ between modules. | `src/cli/util.ts`, `src/cli/summary.ts`, `src/cli/diagnostics/figures.ts` |
| Row order | Task bootstrap depends on the order rows arrive in. | `src/cli/summary.ts` |
| Sorting | `localeCompare` depends on the runtime locale. | `src/cli/research`, `src/cli/diagnostics` |
| Dependencies | `@anthropic-ai/sdk` and `@types/bun` are `latest` in `package.json`. | `package.json` |
| Local config | `judge.toml`, `.env` and `reports/` are not committed. | `.gitignore` |

## Checklist to reproduce a report

1. Install with `bun install --frozen-lockfile` and note the Bun version (`bun --version`).
2. Take the data from a `snapshot.json` rather than the live server.
3. Pass an explicit `--out`, and `--studies` with full ids.
4. Run from the repository root.
5. For judging, use the same model from the same provider as the original results, keep `judge.toml` with the report, set `temperature = 0`, pass a calibration file, and leave `A2E_JUDGE_*` unset.
6. Store `bun.lock` and the git commit with the outputs.

## Known issues

Open items found during an audit. None are fixed by the documentation work.

Reproducibility and setup:

- `package.json` uses `latest` for two dependencies.
- The generated `worker-configuration.d.ts` has no regeneration script.

Security and API behavior:

- `run_judgments` uses `INSERT OR REPLACE` (`src/worker/routes/judge.ts`), while other writes ignore existing rows.
- A malformed `%` escape in a route id returns 500 instead of 400 (`src/worker/index.ts`).
- `GET /v1/studies/:id` returns every case without paging.

Code that can be removed or merged:

- `src/cli/report/markdown.ts` is used only by a test fixture, and six of the seven plots built in `src/cli/report/plots.ts` are discarded.
- `report`, `diagnose` and `research-report` overlap, and three modules draw bar charts and heatmaps.
- Three interval methods and four definitions of a condition exist in `summary.ts`, `research/metrics.ts`, `diagnostics/metrics.ts` and `report/model.ts`.
- Two functions write `attempts.csv` with different columns.
- `deadline`, `inferenceParts` and `telemetry` values reach CSV files but no figure.
- The Worker has an unused `hide` field and an unreachable `MAX_LIMIT` fallback in `src/worker/routes/read.ts`, and duplicate `parse` helpers in `routes/write.ts` and `routes/judge.ts`.
- Migrations `0002_power_modeled.sql` and `0004_power_modeled.sql` share a name. Keep both, because they are already applied.
