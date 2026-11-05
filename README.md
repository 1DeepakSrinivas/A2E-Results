# a2e-results

This repository holds the results database for A2E and the tools that read from it. The A2E runner sends every result to a Cloudflare D1 database through a small Worker. The tools here read those results to judge them with a language model, export them, and write reports.

## Parts

- `worker/` is the Cloudflare Worker and the D1 schema. It checks and stores what the runner sends, and it serves the data to the tools.
- `cli/` is the `a2e-results` command line tool. It has the judge, the results summary, the CSV export, the report with plots, and a one-time import of an old local database.
- `docs/API.md` describes the Worker API that the A2E runner follows.

Both parts use Bun and TypeScript. Run `bun install` in this folder once.

## Set up the Worker

1. Create the database with `bunx wrangler d1 create a2e-results` inside `worker/`, and put the returned id in `worker/wrangler.jsonc`.
2. Apply the schema with `bun run migrate:remote`.
3. Set the two secrets with `bunx wrangler secret put WRITE_TOKEN` and `bunx wrangler secret put READ_TOKEN`. Use two different long random values.
4. Deploy with `bun run deploy`.

For local work, put `WRITE_TOKEN=...` and `READ_TOKEN=...` in `worker/.dev.vars`, run `bun run migrate:local`, and start the Worker with `bun run dev`.

## Use the tools

Copy `.env.example` to `cli/.env` and fill it in. Bun reads that file when you run commands from the `cli/` folder.

```
cd cli
bun src/cli.ts results                  # success summary per condition
bun src/cli.ts export --out ../out      # one CSV row per attempt
bun src/cli.ts report                   # report.md and plots for the newest study
bun src/cli.ts judge                    # judge attempts that wait for a score
bun src/cli.ts import --db PATH         # one-time import of a local native.sqlite3
```

Every command takes `--study` with the first characters of a study id. Without it the newest study is used.

## The judge

The judge sends each packet to OpenRouter through the Anthropic SDK. Copy `cli/judge.example.toml` to `cli/judge.toml` and set `model` and `provider`. The rubrics are in `cli/rubrics`. The judge needs `OPENROUTER_API_KEY`.

Run `bun src/cli.ts judge-probe` once before the first real run. It sends one small packet through each of the three ways of asking for structured output (`output_config`, `tool` and `text`) and prints what each returned. Set `structured` in `judge.toml` to the first one that works for your model.

A judgment counts as provisional until you pass `--calibration FILE`, which holds human-scored examples and a named reviewer. The verdict is worked out in code from the scores, not by the model.

## Tests

- `cd worker && bun run test` runs the Worker against a local D1.
- `cd cli && bun test` runs the judge, rubric, packet, bootstrap and report tests.
