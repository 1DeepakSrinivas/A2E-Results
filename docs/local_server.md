# Run the local server

The local server is the same API as the Cloudflare Worker, running on your computer. It stores results in one SQLite file. It needs only Bun. Use it when you do not want to use cloud workers.

## How it works

The server is a small Bun program in `src/local/`. It uses the Worker's own route code, so the two servers accept the same requests and give the same answers. The Worker code talks to a D1 database, so a small adapter in `src/local/d1.ts` gives it the same database calls on top of `bun:sqlite`. A batch of writes runs in one transaction, so a failed request stores nothing. Foreign keys are on, so a run that names an unknown study is rejected with status 409, as in the cloud.

The files in `migrations/` are the same ones the cloud uses. The server applies each file once, in name order, and records the names it has applied in a table named `_migrations`.

## Start the server

Set `READ_TOKEN` and `WRITE_TOKEN` in `.env` first. The server refuses to start without both.

```sh
bun run serve
```

Example output on the first start:

```
applied 0001_schema.sql, 0002_power_modeled.sql, 0003_scoring_fields.sql, 0004_power_modeled.sql, 0005_turn_call_text.sql
a2e-results listening on http://127.0.0.1:8787 (data/a2e-results.sqlite3)
```

Then set `WORKER_URL=http://localhost:8787` in `.env`. The command line tool and the A2E runner both use that address.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | The port the server listens on. |
| `LOCAL_DB` | `data/a2e-results.sqlite3` | The path of the database file. The folder is created if it is missing. |
| `READ_TOKEN` | none | Required. Allows the read routes. |
| `WRITE_TOKEN` | none | Required. Allows the write routes. |

You can set these in `.env` or in the shell for one command.

```sh
PORT=9000 LOCAL_DB=/tmp/test.sqlite3 bun run serve
```

## Who can connect

The server listens on `127.0.0.1`, so only programs on the same computer can reach it. Every request also needs a bearer token, as described in [Worker API](api.md). A runner on another device, e.g., a Raspberry Pi, cannot reach this server. For that case, use the cloud Worker, or run the runner on the same computer as the server.

## Apply migrations without starting the server

```sh
bun run migrate:db
```

This prints the migrations it applied, or `up to date`. Starting the server does the same thing, so you only need this command to prepare a database ahead of time.

## Where the data is

The database is the file named by `LOCAL_DB`. SQLite also creates two helper files next to it while the server runs, with the endings `-wal` and `-shm`. The `data/` folder is ignored by git.

You can look at the data with the `sqlite3` program while the server runs.

```sh
sqlite3 data/a2e-results.sqlite3 "select state, count(*) from runs group by state"
```

Do not write to the database by hand. Send changes through the API so that the checks in the server run.

## Back up the database

Use SQLite's backup command. It is safe while the server is running.

```sh
sqlite3 data/a2e-results.sqlite3 ".backup data/backup.sqlite3"
```

If you copy the file with `cp` instead, stop the server first, and copy the `-wal` file too if it exists.

## Start over

Stop the server, delete the database files, and start the server again.

```sh
rm -f data/a2e-results.sqlite3 data/a2e-results.sqlite3-wal data/a2e-results.sqlite3-shm
bun run serve
```

## Keep the server running

`bun run serve` runs in the foreground and stops when you close the terminal. To keep it running in the background on a Mac or Linux computer, use `tmux` or a similar tool.

```sh
tmux new -d -s a2e 'cd /path/to/a2e-results && bun run serve'
```

## Send a test request

This command stores a study, and shows that the write token works. Replace the token with your own.

```sh
curl -X PUT http://localhost:8787/v1/studies/test \
  -H "authorization: Bearer $WRITE_TOKEN" \
  -H "content-type: application/json" \
  -d '{"definition":{"suite":"demo"},"cases":[]}'
```

A successful reply looks like `{"id":"test","inserted":1}`. Sending the same request again replies with `"inserted":0`, because writes ignore rows that already exist.

## Differences from the cloud Worker

- The local server accepts request bodies up to 256 MB. The limits on the cloud Worker are set by Cloudflare.
- Only programs on the same computer can reach the local server.
- The two servers keep separate data. Use [the sync command](sync.md) to copy results from one to the other.

## Run the tests

```sh
bun test test/local
```

These tests run the Worker code against a temporary in-memory database, and check the token rules, the migrations, idempotent writes, and the rollback of a bad run.
