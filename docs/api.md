# Worker API for the A2E runner

This page describes the HTTP API that the A2E runner uses to send results to D1. The same API is served by the local Bun server (`bun run serve`), so the runner only needs a different `WORKER_URL`. The Rust client in A2E should follow it. Every request goes to the Worker, never to D1 directly.

## Authentication

Every request needs an `authorization: Bearer <token>` header. The runner uses `WRITE_TOKEN`. The analysis tools in this repository use `READ_TOKEN`. A token only works on the routes of its own kind, so the write token cannot read and the read token cannot post runs. The judge writes `POST /v1/judgments`, `POST /v1/judge_calls` and `PUT /v1/studies/:id/judge_config` also need the write token, so judging needs both tokens.

A missing token gives 401. A wrong token, or a token of the wrong kind, gives 403.

## Errors

Every error has the same JSON body.

```json
{ "error": { "code": "invalid_body", "message": "..." } }
```

- 400 means the body is not valid JSON or does not match the schema. Unknown fields are rejected, so a misspelled field is an error and is not ignored.
- 409 means a database constraint failed, e.g., a run points at a study that was never posted. Nothing from that request is stored.
- 5xx can be retried with the same body.

## Ids and retries

The runner makes all ids itself, so it never has to read from D1.

- A study id is the study hash that A2E already computes.
- A run id is any unique text. The importer uses `<study first 12 characters>-<job first 16 characters>-<attempt>`. Use the same form in the Rust client so a retry always sends the same id.
- A model load id is any unique text, e.g., `<study first 12 characters>-load-<number>`.

Every runner write ignores rows that already exist. Sending the same request twice stores the data once, and the response shows `inserted: 0` the second time. So when a request fails or times out, send it again unchanged. A study that is sent again with a different definition is also ignored, so use a new study id for a changed definition. `POST /v1/judgments` is the exception, because it replaces the link between a run and its judgment.

## Posting order

1. `PUT /v1/studies/:id` once per study.
2. `POST /v1/loads` once per model load.
3. `POST /v1/runs` once per finished attempt.

A run may name a `load_id`. That load must have been posted first.

## Resume state stays on the device

The Worker has no read route for the runner. The runner keeps a small local file next to its run lock. For each job it records the finished attempts, and it uses that file to decide which jobs to skip and which attempt number comes next. An attempt that never finished is never posted, so there is nothing to recover in D1. If the runner catches an interrupt, it may post that attempt with `state` set to `interrupted`.

If the network is down, the runner should keep unposted attempts in a local folder and send them later.

## Routes that need the write token

| Method and path | Body | Notes |
|---|---|---|
| `PUT /v1/studies/:id` | `{ definition, cases[] }` | Each case has `id`, `hash`, `category`, `split`, `tags`, `definition`. |
| `POST /v1/loads` | one load row plus `samples[]` | Fields follow the `model_loads` table. The `id` is chosen by the runner. |
| `POST /v1/loads/:id/samples` | `{ samples[] }` | For a large series that does not fit in the load request. |
| `POST /v1/runs` | `{ run, turns[], tool_calls[], checks[], samples[] }` | One finished attempt, stored in one transaction. |
| `POST /v1/runs/:id/samples` | `{ samples[] }` | More samples for a run that was already posted. |
| `POST /v1/judgments` | `{ run_id, cache_key, rubric, config, response }` | Stores a judgment for a run. Sent by the judge. |
| `POST /v1/judge_calls` | `{ run_id?, purpose, rubric, calls[] }` | Stores the log of requests sent to the judge model. |
| `PUT /v1/studies/:id/judge_config` | `{ config }` | Fixes the judge settings of a study. A different value later gives 409. |

The response to every write is `{ "id": "...", "inserted": <number of rows stored> }`.

## Row fields

Field names match the `runs`, `turns`, `tool_calls`, `checks`, `samples` and `model_loads` tables in `migrations/0001_schema.sql`. The rules are the same as in the local SQLite file. Turns carry `leading_text`, a flag that records whether the turn had text before the tool call. Send it as a boolean. The Worker stores and returns it as 0 or 1, or null when omitted. Tool calls carry `output` and `output_truncated`, the tool result and whether it was cut.

- Required fields on `run` are `id`, `study`, `job`, `attempt`, `state`, `phase`, `model`, `context`, `variant`, `variant_config`, `mode`, `repeat_index`, `case_id`, `category`, `split` and `trace`. All other fields may be left out or sent as null.
- `state` must be `complete` or `interrupted`.
- A number column accepts `true` and `false` and stores 1 and 0.
- A field that holds JSON, e.g., `variant_config`, `evidence`, `final_state`, `arguments` and `props`, may be sent as a JSON value or as text. A value that is not text is stored as its JSON text.
- Child rows (`turns`, `tool_calls`, `checks`, `samples`) must not include `run_id`. The Worker fills it in from the run. A sample inside a run must not include `load_id`.
- `idx` is the position of the row inside its run, starting at 0.

## Size limits

The Worker sends rows to D1 in chunks of about 400 KB, so a run with thousands of samples is fine in one request. If a single request would be several megabytes, post the run first and send the samples with `POST /v1/runs/:id/samples` in parts.

## Routes for the analysis tools

These need the read token.

| Method and path | Use |
|---|---|
| `GET /v1/studies/:id` | One study with its cases. |
| `GET /v1/:table` | One page of `studies`, `cases`, `model_loads`, `runs`, `turns`, `tool_calls`, `checks`, `samples` or `judge_calls`. |
| `GET /v1/views/:name` | `v_run_summary`, `v_category_success`, `v_failures` or `v_resources`. Add `light=1` to `v_run_summary` to leave out the long text columns. Filter `v_resources` by `study`, `device` or `power_modeled`. See below for coverage and per-success costs. |
| `GET /v1/judge/pending` | Attempts that wait for a judge, with their case and tool calls. |
| `GET /v1/judgments/:key` | A stored judgment, used as a cache. |

List routes take equality filters such as `study`, `run_id` and `model`, a `limit` up to 1000, and an `after` cursor. A response has `rows` and `next`. When `next` is not null, send it back as `after` to get the next page.

## Modeled power

`power_scope` is free text. A value that starts with `modeled:` marks `energy_j` and `power_w` as modeled estimates (Raspberry Pi 3B+), and `runs.power_modeled` is 1 for those rows. Mac `powermetrics` reports component power estimates with `power_modeled` set to 0. Compare energy figures only within the same power scope. Missing power stays null.

`v_resources` groups rows by device and `power_modeled` within each study and condition. `scored` counts passed and failed attempts. `energy_reported` and `cpu_reported` count attempts with an energy or CPU time reading, and `energy_scored` and `cpu_scored` count the scored ones. Each per-success cost sums the reading over the scored attempts that have it, failures included, and divides by the successes among them, so `energy_scored / scored` is its coverage. It is null when none of those attempts passed.
