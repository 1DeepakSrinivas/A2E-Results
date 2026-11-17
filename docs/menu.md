# Interactive menu

Run the tool with no command to open the menu.

```sh
bun run cli
```

The menu needs a real terminal. If the input or output is not a terminal, e.g., in a script, the tool prints the usage text instead.

## Keys

- Use the arrow keys to move and Enter to choose.
- Press Esc to go back one step.
- In a list of studies to select, press Space to mark an item and Enter to continue.

## Find a run

The first screen asks how you want to find a run.

| Item | What it does |
|---|---|
| Browse all runs | Lists every study, newest first. The hint shows how many there are. |
| Filter by device, suite, split or model | Asks for each field in turn. Choose All to skip a field. |
| Newest run on a device | Asks for a device and opens its newest study. |
| Compare devices | Shows the newest study of each device side by side. |
| Generate report across studies | Asks which studies to include and where to save the report. See [Usage](usage.md#outputs). |
| Refresh studies | Loads the list from the server again, e.g., after the runner posts new results. |
| Quit | Leaves the menu. |

If the server has no runs, the menu prints `No runs have been uploaded yet.` and exits.

## Actions on a study

After you pick a study, the menu shows what you can do with it.

| Item | What it does |
|---|---|
| Generate full report | Asks for a folder, with a default of `reports/<first 12 characters of the study id>`, and writes the report. |
| Results overview | Prints the success table for the study. |
| Failed attempts | Lists the failed attempts. Pick one to read its details. |
| Export CSV | Asks for a folder, with a default of `out`, and writes `attempts.csv`. |
| Judge pending attempts | Shows how many attempts are waiting. Asks for an optional calibration file, then asks you to confirm before it spends money. |
| Back | Returns to the list of studies. |

## Using the menu with the local server

The menu uses `WORKER_URL`, so it shows whichever server that variable names. To look at the local server, set `WORKER_URL=http://localhost:8787` and make sure `bun run serve` is running.

## When the menu shows an error

An error from the server is printed under the menu, and you stay in the menu. If every screen shows an error, check the server address and tokens as described in [Troubleshooting](troubleshooting.md).
