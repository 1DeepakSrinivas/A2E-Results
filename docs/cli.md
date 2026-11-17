# Command line reference

The tool is run with `bun run cli`. With no command it opens the [interactive menu](menu.md). With a command it does one job and exits, which suits scripts.

```sh
bun run cli <command> [options]
```

Every command reads `WORKER_URL`, `READ_TOKEN` and, for writes, `WRITE_TOKEN` from `.env`. See [Setup](setup.md#settings). The same commands work against the cloud Worker and the local server. The only difference is the value of `WORKER_URL`.

## Choosing a study

Many commands act on one study, which is one upload of results from the runner.

| Flag | Meaning |
|---|---|
| `--study ID` | The first characters of a study id. The first study whose id starts with the text is used. |
| `--device D` | `rpi` (also `pi` or `raspberrypi`) or `mac`. Uses the newest study on that device. |

If you give both, the tool picks the study that matches the id among the studies on that device. If you give neither, `results` and `export` cover every study and `report` uses the newest one.

`diagnose` and `research-report` do not read `--device`. They take `--studies` instead.

## Commands

### runs

Lists the studies as a table.

```sh
bun run cli runs
bun run cli runs --device rpi --split dev
bun run cli runs --json
```

| Flag | Meaning |
|---|---|
| `--device D` | Keep only runs on this device. |
| `--suite S` | Keep only runs of this suite. |
| `--split S` | Keep only runs of this split, e.g., `dev`. |
| `--model M` | Keep only runs that used this model. |
| `--json` | Print JSON instead of a table. |

If nothing matches, the tool prints `no runs match`.

### results

Prints the success summary for each condition, which is a combination of model, variant, context and category.

```sh
bun run cli results --device mac
```

Each line shows the number of attempts, how many were scored, the success rate and how many have no score yet. Add `--json` for the full result.

### export

Writes `attempts.csv` with one row per attempt.

```sh
bun run cli export --out out --device rpi
```

`--out DIR` is required. The folder is created if it does not exist. The command prints the file path and the number of attempts written.

### report

Writes a report for one study, with a Markdown file, figures and tables. See [Usage](usage.md#outputs).

```sh
bun run cli report --device mac --out reports/mac
bun run cli report --run RUN_ID
```

| Flag | Meaning |
|---|---|
| `--out DIR` | The folder to write to. The default is `reports/<first 12 characters of the study id>`. |
| `--run ID` | Also write the resource timeline of one attempt. |

### diagnose

Writes the edge diagnostic report, which compares models and variants by time, memory and temperature. See [Usage](usage.md#outputs) and [Edge diagnostic metrics](diagnostics.md).

```sh
bun run cli diagnose --studies STUDY_ID,OTHER_ID --out reports/edge
bun run cli diagnose --snapshot reports/research-review/snapshot.json --out reports/edge-replay
```

| Flag | Meaning |
|---|---|
| `--studies ID,ID` | The studies to include, separated by commas. Without it the newest study is used. |
| `--snapshot FILE` | Rebuild from a saved snapshot without contacting the server. |
| `--model M`, `--variant V`, `--category C`, `--task T` | Keep only exact matches. |
| `--baseline V` | The variant others are compared with. The default is `autonomous`. |
| `--out DIR` | The folder to write to. The default is `reports/edge-diagnostics`. |

### research-report

Writes one report that covers several studies, with separate sections for each kind of study.

```sh
bun run cli research-report --out reports/research
bun run cli research-report --snapshot reports/research/snapshot.json --out reports/research-rebuilt
```

| Flag | Meaning |
|---|---|
| `--studies ID,ID,...` | Pin the exact studies. Without it the newest study of each kind is used. A prefix that matches more than one study is rejected. |
| `--snapshot FILE` | Rebuild without contacting the server. |
| `--out DIR` | The folder to write to. The default is `reports/research-<start time>`. |

### judge

Scores the attempts that wait for a verdict. This sends requests to a paid model service. See [Usage](usage.md#judge).

```sh
bun run cli judge --device mac
bun run cli judge --study 1a2b3c --calibration calibration.json
```

| Flag | Meaning |
|---|---|
| `--calibration FILE` | A file of human scored examples with a named reviewer. |
| `--config FILE` | The judge settings file. The default is `judge.toml`. |

### judge-probe

Sends one small request through each way of asking for structured output, and prints what came back. Run it once before the first real judge run.

```sh
bun run cli judge-probe
```

Each output line is JSON with `structured`, `ok` and either the verdict or the error. Set `structured` in `judge.toml` to the first one that worked.

### sync

Copies results between the server at `WORKER_URL` and a cloud Worker. See [Sync results](sync.md).

```sh
bun run cli sync pull
bun run cli sync push --cloud-url https://a2e-results.<account>.workers.dev
```

### import

Imports a local `native.sqlite3` file from the runner, once. It needs `WRITE_TOKEN`. Only version 2 of that file format is supported.

```sh
bun run cli import --db path/to/native.sqlite3
```

The command prints how many studies, loads and runs it sent. It is safe to repeat, because writes ignore rows that exist.

## Exit codes

A command exits with 0 when it finishes. It exits with 1 and prints one line to the error output when something fails, e.g., `WORKER_URL is missing`. Running an unknown command prints the usage text and exits with 1.
