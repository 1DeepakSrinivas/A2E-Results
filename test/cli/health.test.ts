import { describe, expect, test } from "bun:test";
import {
  healthSection,
  runHealth,
  throttleFlags,
} from "../../src/cli/diagnostics/health";
import type { Attempt, Study } from "../../src/cli/diagnostics/metrics";

const study = (extra: Partial<Study> = {}): Study => ({
  id: "s",
  definition: {
    runtime: { memory_limit_mb: 768 },
    total_memory_bytes: 951386112,
  },
  rows: [],
  ...extra,
});
const row = (extra: Record<string, unknown>) =>
  ({
    observed: true,
    model: "m",
    throttled: "throttled=0x0",
    major_faults: 0,
    wall_ms: 30000,
    generated_tokens: 20,
    reason: null,
    ...extra,
  }) as unknown as Attempt;

describe("run health", () => {
  test("a clean run reports nothing", () => {
    expect(runHealth(study(), [row({})])).toEqual([]);
    expect(healthSection([])).toBe("");
  });
  test("Pi throttle readings are decoded", () => {
    expect(throttleFlags("throttled=0x50005")).toEqual([
      "under-voltage now",
      "throttled now",
      "under-voltage since boot",
      "throttled since boot",
    ]);
    expect(throttleFlags("throttled=0x0")).toEqual([]);
    expect(throttleFlags("Heavy")).toEqual([]);
    expect(throttleFlags(null)).toEqual([]);
  });
  test("each condition names its evidence", () => {
    const lines = runHealth(
      study({
        definition: {
          runtime: { memory_limit_mb: 4096 },
          total_memory_bytes: 951386112,
        },
        turns: [{ idx: 0, cached_tokens: 329 }],
      }),
      [
        row({ throttled: "throttled=0x50005" }),
        row({
          model: "big",
          major_faults: 60000,
          wall_ms: 300000,
          generated_tokens: null,
          reason: "error sending request: operation timed out",
        }),
        row({
          model: "big",
          observed: false,
          wall_ms: null,
          reason: "cache_reset_failed",
        }),
        row({
          model: "big",
          observed: false,
          wall_ms: null,
          reason: "model_stalled: skipped after 3 attempts with no completed model call",
        }),
      ],
    );
    const text = healthSection(lines);
    for (const part of [
      "Throttled device.** 1 of 2",
      "under-voltage now",
      "paged from storage.** 1 of 2 measured attempts had 10 or more major page faults per second (big)",
      "timed out before any output.** 1 of 2",
      "skipped after a stall.** 1 attempts",
      "lost to a busy server.** 1 attempts",
      "`memory_limit_mb` was 4096, above the 907 MiB",
      "Token counts are overstated",
    ])
      expect(text).toContain(part);
  });
});
