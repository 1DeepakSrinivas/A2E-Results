# Migrations

Each `NNNN_name.sql` file here changes the schema. Wrangler (`bun run migrate:local`, `bun run migrate:remote`) and the local server (`bun run migrate:db`, `bun run serve`) apply them once each, in name order, and record the applied names.

## Rules

- Add a change as a new file with the next number. Never rename or edit a file that has been applied, because the recorded name no longer matches and the file runs again.
- `ALTER TABLE ... ADD COLUMN` fails when run twice.
- Replace a view with `DROP VIEW` followed by `CREATE VIEW`.
- Add the new file to the list in `test/worker/api.test.ts`.

## Do not put data scripts in this folder

Both tools apply every `*.sql` file in this folder, and nothing asks for confirmation. A script such as `prune.sql` placed next to the numbered files would run on the next migrate and delete data. Keep scripts that are not schema changes in `maintenance/`, which the tools do not read.

## maintenance/prune.sql

Deletes every study except a hardcoded list of study id prefixes, together with their rows in all child tables.

1. Back up first, e.g., `bunx wrangler d1 export a2e-results --remote --output backup.sql`.
2. Edit the list of prefixes in every statement. It appears in each `DELETE`.
3. Run it by hand.

```sh
bunx wrangler d1 execute a2e-results --remote --file migrations/maintenance/prune.sql
```

Foreign keys are enforced, so children must be deleted before `runs`. The script deletes `run_judgments` and `judge_calls` before `runs` for that reason. If you add a table that references `runs` or `studies`, add its delete before the parent. Rows in `judgments` have no foreign key and stay.
