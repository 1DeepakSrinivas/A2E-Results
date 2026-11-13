export const benchmarkComparison = `## How A2E compares with other benchmarks

| Benchmark | What it tests and scores | Closest A2E measure |
| --- | --- | --- |
| [BFCL](https://gorilla.cs.berkeley.edu/leaderboard.html) and [BFCL multi-turn methods](https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html) | Function and argument correctness. Multi-turn tests also check state and the execution path. The overall leaderboard averages subcategories. | A2E tracks tool validity, argument errors, and task outcomes. A schema-valid argument can still be wrong for the task. |
| [AgentBoard](https://hkust-nlp.github.io/agentboard/static/leaderboard.html) | Success, completed sub-goals, and valid actions in interactive environments. | A2E reports success, its own milestone scores, and valid tool-call rates. |
| [τ-bench](https://arxiv.org/abs/2406.12045) | Task outcomes in simulated user conversations and success across repeated trials. | A2E reports observed outcomes and repeat counts. Its repeat protocol does not establish τ-bench reliability scores. |
| [MLPerf Client](https://mlcommons.org/benchmarks/client/) and [MLPerf Tiny](https://mlcommons.org/benchmarks/inference-tiny/) | Standardized latency and throughput workloads. Tiny also reports quality and optional energy measurements. | A2E measures whole-task time, model-server timing, and resources during local agent execution. |

The overlap is in what the measures diagnose. A direct score comparison requires the external benchmark’s tasks, scoring rules, and run protocol. No external scores are computed from these A2E runs.
`;
