import { groupAttempts } from "./report/model";
import { column, percentile, sum, type Row } from "./util";

const MB = 1_048_576;

export interface ConditionStats {
  scored: number;
  successRate: number | null;
  medianMs: number | null;
  p95Ms: number | null;
  peakMb: number | null;
  tokensPerSecond: number | null;
}

export interface DeviceSide {
  device: string;
  study: string;
  stats: Map<string, ConditionStats>;
}

export const conditionKey = (model: string, variant: string, context: number) => `${model} · ${variant} @${context}`;

// Success, wall time, peak memory and decode speed per model, variant and context
export function conditionStats(rows: Row[], definition: Row): Map<string, ConditionStats> {
  const out = new Map<string, ConditionStats>();
  for (const g of groupAttempts(rows, definition).groups) {
    const x = g.idx.map((i) => rows[i]);
    const wall = column(x, "wall_ms");
    const peaks = column(x, "combined_peak_bytes").filter((b) => b > 0);
    const tokens = sum(column(x, "generated_tokens"));
    const decode = sum(column(x, "decode_ms"));
    out.set(conditionKey(g.model, g.variant, g.context), {
      scored: g.scored,
      successRate: g.rate,
      medianMs: percentile(wall, 0.5),
      p95Ms: percentile(wall, 0.95),
      peakMb: peaks.length ? Math.max(...peaks) / MB : null,
      tokensPerSecond: tokens !== null && decode !== null && decode > 0 ? tokens / (decode / 1000) : null,
    });
  }
  return out;
}
