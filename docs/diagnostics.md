# Edge diagnostic metrics

The report treats model, harness variant, context, device, and task as experimental
conditions. It does not infer a hardware bottleneck from an architecture label or
a correlation alone.

## Outcomes and time

The latest attempt for a job is selected before filtering the measured phase.
Warm-up is excluded. Interrupted and infrastructure outcomes remain visible but
do not enter task success rates. Pending judgments are not failures. Zero-duration
legacy records do not establish execution speed. Execution resource summaries
include valid measurements from unsuccessful attempts.

Completion quantiles use timed successful attempts. Failure latency uses failed
attempts. Total seconds per success is the preregistered `seconds_per_success`:
wall time of all scored attempts, failures included, divided by successes. It is
unavailable for missing times or zero successes. It is an observed workload cost,
not an estimate of retry-until-success latency. Energy per success uses the
scored attempts with a reading and reports how many had one.

Deadline values average binary completion-within-deadline outcomes within tasks,
then across tasks. Missing completion times are excluded from deadline denominators.
They appear in `conditions.csv` only and no figure draws them.
The conditions CSV includes timed-success coverage. Small-sample p95 values are descriptive.
Repeated deterministic runs do not establish independent-trial pass^k reliability.

The timing matrix uses complete components whose sum agrees with wall time within
2% or 1 ms. Shares divide by the recorded component total and average repeats
within tasks before averaging tasks. Model requests include prefill and decode.
The inference fields in `conditions.csv` use
complete paired prefill/decode/HTTP observations; HTTP residual includes both
transport and unclassified server work. Prefill throughput uses prompt tokens
minus cached tokens. Decode throughput uses generated tokens divided by decode
time. Neither is time to first token. Cross-model token rates also depend on the
tokenizer and output content.

## Resources

Time means use trapezoidal integration over adjacent valid samples. Intervals
longer than the greater of 1 second or three configured sampling intervals are
excluded, as are intervals crossing missing readings. Means describe observed
intervals; coverage is observed duration divided by wall time. Single samples
provide peaks but no time average. Duplicate timestamps add no duration. Missing
sampling configuration defaults to 500 ms for gap detection.

Task-balanced means average repeats within a task before averaging tasks. A model
summary averages its selected conditions equally; the suite summary averages all
selected conditions equally. Both retain the device/study boundary. Different
coverage can still make comparisons misleading; inspect the condition tables.

Memory is sampled process RSS in MiB. The combined series requires both process
readings at the same time. The combined peak never sums independent process peaks.
Mean task peak, p95 attempt peak, maximum peak, and mean memory over time are distinct.
Existing stored peaks remain usable without the underlying samples.

Temperature is the device sensor during execution, not model temperature. First and
last samples may not coincide with exact task boundaries. Mean temperature change
uses those observed endpoints. Sensor identity, ambient conditions, cooling and run
order are not fully recorded in older data. Do not infer causal throttling from a
high temperature. Raw platform throttle flags appear in task details; historical
flags must not be counted as current throttling time.

Measured and modeled energy are separate. Aggregates require complete coverage
and one power scope. A per-success value is reported only when the entire selected
population has that source and scope. CPU time does not substitute for measured
energy. Missing energy provenance is not assumed measured.

## Architecture and causal tests

Reference profiles cover the recorded FunctionGemma 270M, Qwen3 0.6B and LFM2.5
1.2B Instruct identifiers. Unknown models still produce reports with an unavailable
profile. Publisher references do not verify the local binary. The report retains
artifact hash, revision, source, quantization, adapter, threads and offload settings.

Useful follow-up experiments include fixed-task context sweeps, fixed-token
prefill/decode measurements, matched harness variants, controlled starting
temperatures, randomized task order, and sustained workloads. Memory bandwidth,
true first-token timing, and current throttled duration require additional
instrumentation. Do not substitute a golden call sequence for semantic correctness
when alternative valid execution paths exist.

## Compatibility and validation

This feature changes no database schemas or uploads. Optional sample, turn and call
arrays are additive to snapshots. Existing research v1 snapshots remain accepted.
Live reads use existing paginated endpoints. Reports fail visibly on retrieval
errors rather than labeling an incomplete download as missing telemetry.

Run `bun run typecheck` and `bun run test`. Regression tests cover missing data,
nonuniform sampling, long gaps, unequal repeats, simultaneous memory peaks,
non-execution records, retry selection, energy provenance, offline snapshot replay,
SVG generation, CSV exports, and Back navigation. Generated files are not source files and need
not be committed.

## Run conditions

Each study page starts with a "Run conditions to check first" list when the data shows a problem with the run itself. The overview says how many conditions a study has. The list covers:

- a throttle reading other than `0x0`, with the Pi flags decoded (under-voltage, frequency cap, throttling, soft temperature limit)
- attempts with 10 or more major page faults per second, which means the model weights were re-read from storage
- attempts with zero generated tokens, which the check treats as a timeout before any model call returned
- attempts skipped after a stall, and attempts excluded because the cache reset failed
- a `memory_limit_mb` above the device's physical memory
- first turns that report cached tokens, which marks studies recorded before the harness stopped reading `tokens_cached` as a reuse count

Fix these before comparing models. A study with any of them measures the device setup more than the model.

## Figures

The study page shows the figures in reading order, each with one sentence on how to read it. All of them are drawn from rows the Worker already stores, so a report for an old study gets them without a new run.

| Figure | Data | Question |
|---|---|---|
| `performance` | attempt rows | Pass rate, median time per attempt and seconds per passed task, for every harness setup, grouped by model. |
| `variant-changes` | attempt rows | How does each setup change the pass rate against the baseline on shared tasks? |
| `completion` | attempt rows | Median time of passed and failed attempts. |
| `speed` | attempt rows | Prompt-reading and reply-writing tokens per second, and how much prompt each setup makes the model read. |
| `outcomes` | attempt rows | How did each condition's attempts end: passed, wrong result, out of time or budget, or not run? |
| `hardware` | attempt rows, samples, study definition | Memory against device memory, temperature, and paging, per model and setup. Only the memory limit is drawn as a line. |
| `timeline` | samples | Temperature and memory through each attempt, one column per model. |
| `constraints` | attempt rows | What paging and temperature cost: CPU use against page faults, reply speed against temperature. |
| `tasks-outcome` | attempt rows | Linked, not embedded: what happened on each task in each condition, with the reason. |

The last four figures describe the raw data and choose no threshold or summary:

| Figure | Data | Shows |
|---|---|---|
| `attempts` | attempt rows | Every attempt as a dot at its wall time, coloured by how it ended. |
| `scaling` | turns | Seconds against tokens for each model call, with a least-squares line per model and its slope. |
| `prompt-size` | turns | Prompt tokens against the number of tools shown, on the first call of each attempt. |
| `tools` | calls | Which tools each model called and whether the call ran, failed or was rejected. |

Temperature and paging figures, the "Relations in the attempt data" table and the model architecture notes sit under "Secondary measures" at the end of each study page, after the main results. Page fault counts, minimum available memory, temperature change, deadline thresholds and the HTTP residual are in the CSV files, not the main tables. Paging still shows in the run checks and the hardware figure, because weights paged from storage make the times meaningless. The relations table gives Spearman rank correlations between per-attempt measures, for all models and for each model. It reports the value and the number of attempts and makes no claim about cause.

A condition in which no model call completed is drawn as one marked line that says why, instead of a row of zero bars. Figures that would be mostly zeros or "n/a" are not drawn.

A limit is drawn apart from a wrong result everywhere. A model that timed out did not answer wrongly, and the two need different fixes.

