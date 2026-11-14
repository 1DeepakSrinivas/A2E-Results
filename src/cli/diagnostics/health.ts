import type { Row } from "../util";
import type { Attempt, Study } from "./metrics";

const PI_FLAGS: [number, string][] = [
  [0, "under-voltage now"],
  [1, "frequency capped now"],
  [2, "throttled now"],
  [3, "soft temperature limit now"],
  [16, "under-voltage since boot"],
  [17, "frequency capped since boot"],
  [18, "throttled since boot"],
  [19, "soft temperature limit since boot"],
];

/** Names for a Pi `get_throttled` reading; empty for a clean or non-Pi reading. */
export function throttleFlags(reading: unknown): string[] {
  if (typeof reading !== "string") return [];
  const hex = reading.trim().toLowerCase().replace(/^throttled=/, "");
  if (!/^0x[0-9a-f]+$/.test(hex)) return [];
  const bits = Number.parseInt(hex, 16);
  return PI_FLAGS.filter(([bit]) => (bits & (1 << bit)) !== 0).map(
    ([, name]) => name,
  );
}

const throttled = (r: Row) =>
  typeof r.throttled === "string" &&
  !["", "0x0", "throttled=0x0", "nominal"].includes(
    r.throttled.trim().toLowerCase(),
  );
const timedOut = (r: Row) =>
  typeof r.reason === "string" && /\btimed out\b|\btimeout\b/i.test(r.reason);
/** Sustained re-reading of mapped model pages; a warm model shows almost none. */
const paging = (r: Row) =>
  typeof r.major_faults === "number" &&
  typeof r.wall_ms === "number" &&
  r.wall_ms > 0 &&
  r.major_faults / (r.wall_ms / 1000) >= 10;
const share = (n: number, of: number) => `${n} of ${of}`;
const models = (rows: Row[]) =>
  [...new Set(rows.map((r) => String(r.model)))].sort().join(", ");

/**
 * Conditions that make a study's timings or pass rates unrepresentative.
 * Each line names the evidence so the reader can check it in the attempt data.
 */
export function runHealth(s: Study, rows: Attempt[]): string[] {
  const out: string[] = [];
  const ran = rows.filter((r) => r.observed);
  const hot = ran.filter(throttled);
  if (hot.length) {
    const readings = [...new Set(hot.map((r) => String(r.throttled)))];
    const flags = [...new Set(readings.flatMap(throttleFlags))];
    out.push(
      `**Throttled device.** ${share(hot.length, ran.length)} measured attempts ran with throttle reading ${readings.map((x) => `\`${x}\``).join(", ")}${flags.length ? ` (${flags.join(", ")})` : ""}. The CPU was slowed, so times and token rates understate the device. Under-voltage is a power supply fault, not a thermal limit.`,
    );
  }
  const thrash = ran.filter(paging);
  if (thrash.length)
    out.push(
      `**Model weights paged from storage.** ${share(thrash.length, ran.length)} measured attempts had 10 or more major page faults per second (${models(thrash)}). The weights did not stay in memory, so these attempts measure storage speed. A warm model that fits shows almost no major faults.`,
    );
  const stalled = ran.filter(
    (r) => timedOut(r) && !(Number(r.generated_tokens) > 0),
  );
  if (stalled.length)
    out.push(
      `**Calls timed out before any output.** ${share(stalled.length, ran.length)} measured attempts ended with no completed model call (${models(stalled)}). They count as failures, but they show that the model could not run within the call budget on this device, not that it answered wrongly.`,
    );
  const skipped = rows.filter(
    (r) => typeof r.reason === "string" && r.reason.startsWith("model_stalled"),
  );
  if (skipped.length)
    out.push(
      `**Attempts skipped after a stall.** ${skipped.length} attempts were not run because earlier attempts for the same model returned no model call (${models(skipped)}). They are excluded, so the pass rate covers only the attempts that ran.`,
    );
  const reset = rows.filter((r) => r.reason === "cache_reset_failed");
  if (reset.length)
    out.push(
      `**Attempts lost to a busy server.** ${reset.length} attempts were excluded because the cache reset failed (${models(reset)}). This follows a timed-out call that was still running. Rerun them with \`--retry-failed\` on a harness that waits for the slot.`,
    );
  const limit = Number(s.definition.runtime?.memory_limit_mb);
  const total = Number(s.definition.total_memory_bytes) / 1048576;
  if (limit > 0 && total > 0 && limit > total)
    out.push(
      `**Memory guard inactive.** \`memory_limit_mb\` was ${limit}, above the ${Math.round(total)} MiB of physical memory, so the guard could not stop an attempt.`,
    );
  // The cache is erased before each attempt, so a first turn cannot reuse tokens
  const doubled = (s.turns ?? []).some(
    (t) => t.idx === 0 && Number(t.cached_tokens) > 0,
  );
  if (doubled)
    out.push(
      "**Token counts are overstated.** First turns report cached tokens although the cache is erased before each attempt. This harness version recorded the slot size as the cached count, so prompt tokens and the cache fraction are too high. Prefill and decode rates are not affected.",
    );
  return out;
}

/** Markdown section for the conditions above; empty when there are none. */
export function healthSection(lines: string[]): string {
  return lines.length
    ? `## Run conditions to check first\n\n${lines.map((l) => `- ${l}`).join("\n")}\n\n`
    : "";
}
