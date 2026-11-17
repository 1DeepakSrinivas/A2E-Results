# Setup

There are two ways to run the results server. Both expose the same API (see [api.md](api.md)), so the A2E runner and the CLI only need a different `WORKER_URL`.

| Mode | Needs | Storage |
|---|---|---|
| Local server | Bun | SQLite file at `data/a2e-results.sqlite3` |
| Cloudflare Worker | Bun and a Cloudflare account | D1 database |

## Prerequisites

- Bun 1.3 or newer. Tested with 1.3.1.
- A Cloudflare account and `wrangler login`, only for the Worker mode.
- An OpenRouter API key, only for the judge.

## Install

```sh
git clone <repo-url> a2e-results
cd a2e-results
bun install --frozen-lockfile
```

Run every command from the repository root. Default paths such as `judge.toml`, `rubrics/` and `reports/` resolve against the current directory.

## Settings

Copy the template and fill it in.

```sh
cp .env.example .env
```

The CLI and the local server read `.env` from the repository root. A variable already set in your shell wins over the file.

| Variable | Used by | Required | Meaning |
|---|---|---|---|
| `WORKER_URL` | CLI, runner | yes | Base URL of the server. |
| `READ_TOKEN` | CLI, server | yes | Token for read routes. |
| `WRITE_TOKEN` | runner, `import`, `judge`, `sync`, server | for writes and judging | Token for write routes. |
| `OPENROUTER_API_KEY` | `judge`, `judge-probe` | for judging | OpenRouter key. |
| `A2E_JUDGE_MODEL` | `judge` | no | Overrides `model` in `judge.toml`. |
| `A2E_JUDGE_PROVIDER` | `judge` | no | Overrides `provider` in `judge.toml`. |
| `PORT` | local server | no | Default 8787. |
| `LOCAL_DB` | local server | no | Default `data/a2e-results.sqlite3`. |
| `CLOUD_URL`, `CLOUD_READ_TOKEN`, `CLOUD_WRITE_TOKEN` | `sync` | for sync | The cloud Worker to copy to or from. |

Make the two tokens different, long and random.

```sh
openssl rand -hex 32
```

## Option A: local server

1. Set `READ_TOKEN` and `WRITE_TOKEN` in `.env`, and set `WORKER_URL=http://localhost:8787`.
2. Run `bun run serve`. It applies pending migrations and listens on `127.0.0.1:8787`.
3. Check it.

```sh
curl -H "authorization: Bearer $READ_TOKEN" http://localhost:8787/v1/studies
```

An empty database returns `{"rows":[],"next":null}`.

`bun run migrate:db` applies migrations without starting the server. The server accepts connections from the same computer only. See [Local server](local_server.md) for backups, resets and running it in the background, and [Sync](sync.md) to copy results to or from the cloud.

## Option B: Cloudflare Worker

1. Log in with `bunx wrangler login`.
2. Create the database with `bunx wrangler d1 create a2e-results`. `wrangler.jsonc` names the database but holds no id, so Wrangler finds your database by that name in your account. To use another name, change `database_name` in `wrangler.jsonc` and the name in the `migrate:*` scripts.
3. Apply the schema with `bun run migrate:remote`.
4. Store the tokens as Worker secrets.

```sh
bunx wrangler secret put WRITE_TOKEN
bunx wrangler secret put READ_TOKEN
```

5. Deploy with `bun run deploy`, then set `WORKER_URL` in `.env` to the printed `*.workers.dev` address.

For scripts and CI, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment instead of running `wrangler login`.

### Wrangler dev

`bun run dev` runs the Worker on your computer against a local D1 copy. Create `.dev.vars` first, because the Worker returns 500 on every request when a token is missing.

```sh
cp .dev.vars.example .dev.vars
bun run migrate:local
bun run dev
```

## Judge settings

```sh
cp judge.example.toml judge.toml
```

Set `model` and `provider`. Use the same model from the same provider as the original results, because the same model id can behave differently across providers and scores will not be comparable. `judge.toml` is not committed, so record the values you used alongside any results you publish. See [usage.md](usage.md#judge) for all keys.

## Verify the install

```sh
bun run typecheck
bun run test
```

`bun run test` runs the Worker tests with Vitest and the CLI and local server tests with `bun test`.
