# Troubleshooting

Find the message you see, and follow the steps under it. Errors from the command line tool print as one line. Errors from the server are JSON with a `code` and a `message`, and the tool shows them as `<status> <code>: <message>`.

## Quick checks

Run these in order. The first one that fails shows where the problem is.

```sh
# 1. Is the server up? Replace the token with your read token.
curl -i http://localhost:8787/v1/studies -H "authorization: Bearer $READ_TOKEN"

# 2. Does the tool reach it?
bun run cli runs

# 3. Do the tests pass?
bun run test
```

A reply with status 200 to the first command means the server is up and the read token works.

## Settings errors

### WORKER_URL is missing, READ_TOKEN is missing or WRITE_TOKEN is missing

The variable is not set in `.env` or in your shell. Add it. Run the tool from the repository folder, because `.env` is found relative to the code.

### --cloud-url or CLOUD_URL is missing, or CLOUD_READ_TOKEN and CLOUD_WRITE_TOKEN are required

The `sync` command needs the cloud variables. See [Sync results](sync.md).

### OPENROUTER_API_KEY is missing

The judge needs the key. See [Usage](usage.md#judge).

### judge config not found, or configure judge.model and judge.provider explicitly

Copy `judge.example.toml` to `judge.toml`, and fill in `model` and `provider`. All keys are listed in [Usage](usage.md#judge-toml).

## Connection errors

### fetch failed, or Unable to connect

The tool cannot reach `WORKER_URL`.

- For the local server, check that `bun run serve` is running in another terminal.
- Check the port. If you set `PORT`, `WORKER_URL` must use the same port.
- Use `localhost` or `127.0.0.1`. The local server does not accept connections from other computers.
- For the cloud, check the address printed by `bun run deploy`.

## Server errors

### 401 unauthorized

The request had no bearer token. Check that the token variable is set and not empty.

### 403 forbidden

The token is wrong, or it is the wrong kind for the route. Posting results and judge writes need `WRITE_TOKEN`. Reading needs `READ_TOKEN`. Judging needs both. If the tool says `WRITE_TOKEN is missing`, set it in `.env`.

- For the local server, the token must equal the value in `.env` when the server started. After you change a token, restart the server.
- For the cloud, the token must equal the Worker secret. Set it again with `bunx wrangler secret put READ_TOKEN`.

### 500 unconfigured

The server was started without a token of that kind. Cloud Workers need both secrets. The local server refuses to start without both, so this error on the local server means the process was started in some other way.

### 400 invalid_body

The body does not match the schema. The message lists the field. Unknown fields are rejected, so a misspelled field name is an error. See [Worker API](api.md).

### 404 not_found

The path or the study does not exist. Check the spelling of the study id.

### 409 conflict

A database rule failed, e.g., a run names a study that was never posted. Nothing from that request was stored. Post the study first with `PUT /v1/studies/:id`, and then post the run.

### 409 judge_config_frozen

The judge settings of this study were fixed by an earlier run, and your settings differ. Use the original settings, or create a new study.

## Local server problems

### WRITE_TOKEN and READ_TOKEN must be set in .env or the shell

Add both to `.env` and start again.

### Failed to start server, port in use

Another program uses the port. Pick another port, and change `WORKER_URL` to match.

```sh
PORT=8788 bun run serve
```

To find the program that holds the port, run `lsof -i :8787`.

### The database is locked

Only one server should use a database file at a time. Stop any other `bun run serve` that uses the same `LOCAL_DB`. Reading with the `sqlite3` program while the server runs is safe.

### The tool shows no runs, but the runner says it posted them

The runner and the tool may point at different servers. Print `WORKER_URL` in both places. A local server and the cloud Worker keep separate data. Use [sync](sync.md) to copy results from one to the other.

### I deleted the database by mistake

Restore it from a backup file, or start over. See [Run the local server](local_server.md) and [Database](database.md#backup-and-restore).

## Cloud problems

### wrangler asks to log in

Run `bunx wrangler login`.

### D1 error, no such table

The schema was not applied. Run `bun run migrate:remote`. For Wrangler's local mode, run `bun run migrate:local`.

### Every request to `bun run dev` returns 500

The Worker has no tokens. Copy `.dev.vars.example` to `.dev.vars` and try again.

### The deployed Worker uses the wrong database

Wrangler finds the database by `database_name` in `wrangler.jsonc`. Check that name, and check that `wrangler login` (or `CLOUDFLARE_ACCOUNT_ID`) points at the account that holds the database.

## Report and export problems

### no study matches X

The text after `--study` matches no study id on that device. Run `bun run cli runs --json` to see the ids.

### Ambiguous prefix

A study prefix matches more than one study. Use more characters of the id.

### The report is missing a study

`research-report` includes studies without scored outcomes only in the coverage appendix. Check `appendix.md`.

## Still stuck

Run the tests. If `bun run test` passes, the code is working and the problem is in the settings or the server address.
