# Usage

Run commands from the repository root with `bun run cli <command>`. Without a command on a terminal, the CLI opens an interactive menu. Without a terminal, it prints usage. Unknown flags are rejected.

## Selecting a study

Most commands take `--study` (the first characters of a study id, which must be unambiguous) or `--device` (`rpi`, `pi`, `raspberrypi` or `mac`) to use the newest study on that device. With neither, `results` and `export` cover every study and `report` uses the newest one.

## Commands

| Command | Flags | Output |
|---|---|---|
| `runs` | `--device --suite --split --model --json` | Table of studies, or JSON. |
| `results` | `--study --device --json` | Success summary per condition. |
| `export` | `--out DIR` (required), `--study --device` | `DIR/attempts.csv`, one row per attempt. |
| `report` | `--study --device --out DIR --run ID` | Single study report. Default `reports/<study id, 12 characters>`. |
| `diagnose` | `--studies ID,ID` or `--snapshot FILE`, `--model --variant --category --task --baseline --out DIR` | Diagnostic report. Default `reports/edge-diagnostics`. |
| `research-report` | `--studies ID,ID` or `--snapshot FILE`, `--out DIR` | Combined report for several suites. Default `reports/research-<time>`. |
| `judge` | `--study --device --calibration FILE --config FILE` | Judges pending attempts and prints a JSON summary. Needs `READ_TOKEN` and `WRITE_TOKEN`. |
| `judge-probe` | `--config FILE` | Tries each structured output mode once. |
| `import` | `--db PATH` | One-time upload of a local `native.sqlite3`. Needs `WRITE_TOKEN`. |
| `sync pull\|push` | `--cloud-url URL` | Copies studies, loads and attempts between servers. |

Examples:

```sh
bun run cli runs --device rpi --json
bun run cli export --device mac --out out
bun run cli diagnose --studies 69bc73c066ab,a1b2c3d4e5f6 --out reports/edge
bun run cli diagnose --snapshot reports/edge/snapshot.json --out reports/edge-replay
bun run cli research-report --out reports/research
```

`diagnose` without `--studies` uses the newest study overall. `--device` is not read by `diagnose` or `research-report`. `--baseline` defaults to `autonomous`. `research-report` without `--studies` needs the Mac suites `test_filesystem`, `test_compute` and `test_data_web`, plus the newest Pi study.

## Outputs

`diagnose`, `report` and the `diagnostics/` folder of `research-report` write the same layout.

```
report.md              overview and study sections
studies/study-N.md     one page per study
plots/*.svg            figures
*.csv                  conditions, categories, variants, models, resources, tool-calls,
                       checks, turns, samples, attempts, tasks
metrics.json           computed metrics
snapshot.json          source records for offline replay
```

`research-report` adds `appendix.md`, `plots/suite-N-*.svg` and its own `snapshot.json` and `metrics.json`. Its report has the preregistered measures per condition (`success_rate`, `seconds_per_success`, `waste_share`, `parse_failure_share`, `peak_rss`, CPU and energy per success with coverage), judge agreement with the checks, and the H1 equivalence test per suite. `export` writes only `attempts.csv`, with the raw view columns. The `attempts.csv` in report folders has different columns, so do not mix the two.

See [diagnostics.md](diagnostics.md) for what each metric and figure means.

## Changing outputs

The report formats are fixed in code. There is no format flag and no switch to skip figures.

| To change | Edit |
|---|---|
| Figure colours | `src/cli/report/svg.ts`, `src/cli/diagnostics/figures.ts` |
| Figure list and order | `src/cli/diagnostics/index.ts` |
| Metric definitions | `src/cli/diagnostics/metrics.ts` |
| CSV columns | `src/cli/diagnostics/index.ts` |
| Success summary | `src/cli/summary.ts` |

After a change, run `bun run test`. The report tests use fixtures and check CSV, SVG and replay output.

## Snapshots

Reports read the server live. Pagination is not transactional, so a report made while the runner is writing can differ from the next one. To freeze the input, run a report once and replay it.

```sh
bun run cli diagnose --studies ID --out reports/a
bun run cli diagnose --snapshot reports/a/snapshot.json --out reports/a-replay
```

`diagnose` accepts snapshot versions 1 and 2. `research-report --snapshot` accepts version 1 only, so use a `research-report` snapshot there.

## Judge

The judge scores attempts that have no verdict. It sends each packet to OpenRouter and computes the verdict in code from the scores.

1. Copy `judge.example.toml` to `judge.toml` and set `model` and `provider`.
2. Run `bun run cli judge-probe`, and set `structured` to the first mode that works.
3. Run `bun run cli judge --calibration calibration.json`.

Without `--calibration`, every verdict is provisional. A provisional verdict still counts in the success numbers, and the report says how many attempts it covers, so judged cases no longer drop out of the results. A judge that cites an evidence id that is not in the packet keeps its verdict; the id is dropped and listed under `unknown_evidence_ids`. Judging spends money, and the interactive menu asks for confirmation first.

### judge.toml

All keys sit under `[judge]`. Unknown keys are rejected.

| Key | Default | Meaning |
|---|---|---|
| `model` | none, required | OpenRouter model id. |
| `provider` | none, required | Provider pinned for routing. No fallback to other providers. |
| `max_tokens` | 2048 | Output limit per request. |
| `timeout_seconds` | 120 | Request timeout. |
| `max_requests` | 100 | Budget. Calibration requests count. |
| `rubrics_dir` | `rubrics` | Folder of rubric files. |
| `structured` | `output_config` | `output_config`, `tool` or `text`. |
| `base_url` | `https://openrouter.ai/api` | API base. |
| `temperature` | provider default | 0 to 1. Set 0 for the most repeatable scores. |

### Rubrics

A rubric is a TOML file in `rubrics/`. The `name` must equal the file name without `.toml`. The label stored with results is `name-vN`.

```toml
name = "retrieval_summary"
version = 1
instructions = "..."
guidance = "..."

[verdict]
fail_below = 8   # total below this fails
pass_total = 13  # total at least this, and every score at least pass_each, passes
pass_each = 3

[[dimensions]]
name = "factual_support"
descriptors = ["score 0 text", "score 1 text", "score 2 text", "score 3 text", "score 4 text"]
```

Each dimension needs exactly five descriptors, for scores 0 to 4. The verdict is `unscored` when the model reports insufficient evidence, `fail` on a central unsupported claim or a low total, `pass` when both pass thresholds are met, and `partial` otherwise.

### Calibration file

```json
{
  "reviewed_by": "name",
  "rubric": "retrieval_summary",
  "cases": [
    { "packet": {}, "expected_verdict": "pass", "scores": { "factual_support": 4 } }
  ]
}
```

At least four cases are required, each with a score from 0 to 4 for every dimension. Calibration passes when the mean absolute score error is at most 0.75 and verdict agreement is at least 0.8. A failed calibration stops the run.

## Sync

`sync` copies between the server at `WORKER_URL` and the cloud Worker named by `CLOUD_URL`, `CLOUD_READ_TOKEN` and `CLOUD_WRITE_TOKEN`. `pull` copies cloud to local, and `push` copies local to cloud. Existing rows are skipped, so repeating a command is safe. Judge verdicts and judge call logs are not copied.

## Import

`import --db PATH` reads a `native.sqlite3` from the runner with `PRAGMA user_version = 2` and posts it to the server. It needs `WORKER_URL` and `WRITE_TOKEN`.
