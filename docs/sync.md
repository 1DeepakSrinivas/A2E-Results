# Sync results between local and cloud

The sync command copies results between the server at `WORKER_URL` and a cloud Worker. Use it to move results to your computer, to publish local results to the cloud, or to keep a copy of one in the other.

## What is copied

- Studies and their cases.
- Model loads and their resource samples.
- Attempts (runs), with their turns, tool calls, checks and samples.

## What is not copied

- Judge verdicts and the judge call log. Run the judge again on the destination if you need them there.

## Settings

The command always uses two servers. The server at `WORKER_URL` is the local one. The cloud Worker is named by separate variables.

```sh
# the local server
WORKER_URL=http://localhost:8787
READ_TOKEN=<local read token>
WRITE_TOKEN=<local write token>

# the cloud Worker
CLOUD_URL=https://a2e-results.<account>.workers.dev
CLOUD_READ_TOKEN=<cloud read token>
CLOUD_WRITE_TOKEN=<cloud write token>
```

You can pass the cloud address as a flag instead of `CLOUD_URL`.

```sh
bun run cli sync pull --cloud-url https://a2e-results.<account>.workers.dev
```

## Commands

| Command | Direction |
|---|---|
| `bun run cli sync pull` | Reads from the cloud Worker and writes to the server at `WORKER_URL`. |
| `bun run cli sync push` | Reads from the server at `WORKER_URL` and writes to the cloud Worker. |

Both commands print how many studies, loads and runs they sent.

```json
{
  "studies": 1,
  "loads": 0,
  "runs": 1
}
```

## How to move your cloud results to your computer

1. Start the local server with `bun run serve`.
2. Fill in the six variables above.
3. Run `bun run cli sync pull`.
4. Check the copy with `bun run cli runs`.

## How to publish local results to the cloud

1. Make sure the cloud Worker is deployed. See [Setup](setup.md#option-b-cloudflare-worker).
2. Fill in the six variables above.
3. Run `bun run cli sync push`.

## Running it again

Every write ignores rows that already exist, so you can run a sync as often as you like. A second run stores only what is new. The counts in the output are the number of items the command sent, not the number that were new.

An attempt that already exists on the destination is not changed, even if it differs from the source.

## Size and time

The command reads every run through the API and sends each one in its own request. A large database takes a while. If it stops partway, run it again. It continues without storing duplicates.

## Errors

- `--cloud-url or CLOUD_URL is missing` means the cloud address was not given.
- `CLOUD_READ_TOKEN and CLOUD_WRITE_TOKEN are required` means one of the cloud tokens is not set.
- `403 forbidden` means a token is wrong or is the wrong kind for that route. Check that the read token and write token are not swapped.
- `409 conflict` means the destination refused a row because of a database rule. This is rare because studies are sent before the runs that name them.

More help is in [Troubleshooting](troubleshooting.md).
