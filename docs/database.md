# Database

The schema lives in `migrations/*.sql` and is the source of truth. The same files build the D1 database and the local SQLite file.

## Tables

| Table | Key | Holds |
|---|---|---|
| `studies` | `id` | Study definition and the frozen `judge_config`. |
| `cases` | `(study, id)` | Task definitions with `category`, `split`, `tags`. |
| `model_loads` | `id` | One model load per study, model and context, with load time and peak memory. |
| `runs` | `id`, unique `(study, job, attempt)` | One finished attempt. Identity, outcome (`status`, `failure_class`, `answer`), and about 40 metric columns for tokens, timing, memory, CPU, energy and page faults. |
| `turns` | `(run_id, idx)` | One model call within a run. |
| `tool_calls` | `(run_id, idx)` | One tool call with arguments, output, validity and error. |
| `checks` | `(run_id, idx)` | One scoring check with `kind`, `label`, `passed`. |
| `samples` | `(run_id or load_id, idx)` | Resource readings over time (memory, CPU, temperature, power, faults). |
| `judgments` | `cache_key` | Judge responses, keyed by a hash of config, rubric and packet. |
| `run_judgments` | `run_id` | Links a run to its judgment. |
| `judge_calls` | `id` | Log of each request sent to the judge model. |

JSON values are stored as text. Booleans are stored as 0 and 1.

## Views

| View | Use |
|---|---|
| `v_run_summary` | Latest attempt per job, with `verdict`, `excluded`, `pending`, `passed` and `outcome`. |
| `v_category_success` | Scored, passed, pending and excluded counts per condition and category. |
| `v_failures` | Failure classes per condition. |
| `v_resources` | Resource use per device and power scope, with energy and CPU seconds per success and their coverage. |

`outcome` is `passed`, `failed`, `pending` (waiting for a verdict) or `excluded` (interrupted, or the harness or host failed). Every view counts from it, and `src/cli/outcome.ts` applies the same rule to rows from older databases.

## Migrations

Each file runs once, in name order. Add a change as a new file with the next number, for example `0006_name.sql`.

- Never rename or edit an applied file. Applied names are recorded, so a rename makes `migrate:remote` run the file again.
- `ALTER TABLE ... ADD COLUMN` is not idempotent. Running it twice fails.
- Views are replaced with `DROP VIEW` followed by `CREATE VIEW`, as in `0004_power_modeled.sql`.
- `test/worker/api.test.ts` lists the migration files by hand. Add the new file there, or the Worker tests will not see it.

Apply and list them with:

```sh
bun run migrate:local     # wrangler local D1
bun run migrate:remote    # Cloudflare D1
bun run migrate:db        # local Bun server database
bunx wrangler d1 migrations list a2e-results --remote
```

Applied names are stored in `d1_migrations` (D1) or `_migrations` (local Bun database).

## Inspecting data

Local Bun server database:

```sh
sqlite3 data/a2e-results.sqlite3 ".tables"
sqlite3 -header -column data/a2e-results.sqlite3 "SELECT study, count(*) FROM runs GROUP BY study"
```

Cloudflare D1:

```sh
bunx wrangler d1 execute a2e-results --remote --command "SELECT id, created_at FROM studies"
bunx wrangler d1 execute a2e-results --local  --command "SELECT count(*) FROM runs"
```

The `--local` database file sits under `.wrangler/state/v3/d1/`.

## Backup and restore

```sh
bunx wrangler d1 export a2e-results --remote --output backup.sql
bunx wrangler d1 execute a2e-results --local --file backup.sql
```

`backup.sql` can reach tens of megabytes and contains all study data, so it is not committed. For the local Bun database, copy the SQLite file while the server is stopped.

## Removing studies

Delete from the child tables first, because foreign keys are enforced. For a study id `S`, delete in this order: `samples`, `checks`, `tool_calls`, `turns`, `run_judgments`, `judge_calls`, `runs`, `model_loads`, `cases`, `studies`. Judge rows reference `runs(id)`, so a prune that skips them fails. Rows in `judgments` have no foreign key and can remain. Take a backup first. `migrations/maintenance/prune.sql` does this for a hardcoded list of studies to keep, and `migrations/README.md` explains why it must not sit next to the numbered migrations.
