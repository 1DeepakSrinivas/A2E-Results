# a2e-results

A results store for the A2E runner, and the tools that read it. The runner posts attempts to a small HTTP server backed by SQLite (local) or Cloudflare D1 (cloud). The CLI then summarizes, judges, exports and reports on those results.

```
A2E runner  -->  server (src/worker, local Bun or Cloudflare)  -->  SQLite / D1
                          ^
                          |  GET
                    CLI (src/cli): results, judge, diagnose, reports
```

## Requirements

- Bun 1.3 or newer
- Cloudflare account, only for the cloud Worker
- OpenRouter API key, only for the judge

## Quickstart (local, no Cloudflare)

```sh
git clone <repo-url> a2e-results && cd a2e-results
bun install --frozen-lockfile
cp .env.example .env
```

Edit `.env`. Set `READ_TOKEN` and `WRITE_TOKEN` to two different random values, and set `WORKER_URL=http://localhost:8787`.

```sh
bun run serve                 # terminal 1: applies migrations, listens on 127.0.0.1:8787
bun run cli runs              # terminal 2: lists studies (empty on a new database)
```

Point the A2E runner at the same `WORKER_URL` and `WRITE_TOKEN` to fill the database. To use Cloudflare instead, follow [docs/setup.md](docs/setup.md#option-b-cloudflare-worker).

## Layout

| Path | Contents |
|---|---|
| `src/worker/` | HTTP API (Cloudflare Worker code, also served locally). |
| `src/local/` | Bun server and SQLite adapter that run the Worker code without Cloudflare. |
| `src/cli/` | The `a2e-results` command line tool. |
| `migrations/` | Database schema, applied in name order. |
| `rubrics/` | Judge rubrics. |
| `test/` | Worker, local server and CLI tests. |
| `docs/` | Documentation. |

## Common commands

```sh
bun run cli results                    # success summary per condition
bun run cli export --out out           # attempts.csv
bun run cli diagnose --out reports/x   # diagnostic report
bun run cli judge                      # score pending attempts
bun run test                           # Vitest and bun test
bun run typecheck
```

Run everything from the repository root.

## Documentation

- [Setup](docs/setup.md): install, settings, local and Cloudflare setup.
- [Usage](docs/usage.md): every command, outputs, judge, snapshots.
- [Command line reference](docs/cli.md): each command with its flags, examples and exit codes.
- [Interactive menu](docs/menu.md): each menu item and key.
- [Local server](docs/local_server.md): run, configure, back up and reset the server that needs no Cloudflare.
- [Sync](docs/sync.md): copy results between the local server and the cloud Worker.
- [Database](docs/database.md): tables, migrations, inspecting and backing up data.
- [API](docs/api.md): HTTP routes for the runner and the tools.
- [Diagnostics](docs/diagnostics.md): what the report metrics and figures mean.
- [Reproducibility](docs/reproducibility.md): what is deterministic, a checklist, and known issues.
- [Troubleshooting](docs/troubleshooting.md): error messages and fixes.
