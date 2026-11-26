import { createHash } from "node:crypto";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Row = Record<string, any>;

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map((k) => [k, sorted((value as Row)[k])]),
    );
  }
  return value;
}

export function canonical(value: unknown): string {
  return JSON.stringify(sorted(value));
}

export function canonicalHash(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export function equal(a: unknown, b: unknown): boolean {
  return canonical(a ?? null) === canonical(b ?? null);
}

// Truncates at a UTF-8 byte limit on a character boundary
export function textLimit(text: string, max: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return text;
  let end = max;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return `${new TextDecoder().decode(bytes.slice(0, end))}\n[truncated]`;
}

export function parseJson(text: unknown): any {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const isOne = (v: unknown) => v === 1 || v === true;

const EXCLUDED = new Set(["infrastructure", "infrastructure_failure", "interrupted"]);

// Attempt that says nothing about the model: the harness or host failed
export const isExcluded = (r: Row) => EXCLUDED.has(r.status) || EXCLUDED.has(r.failure_class);

export function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

// Nearest-rank percentile of unsorted values
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sortedValues = [...values].sort((a, b) => a - b);
  const index = Math.min(Math.max(Math.ceil(sortedValues.length * p), 1) - 1, sortedValues.length - 1);
  return sortedValues[index];
}

export function column(rows: Row[], key: string): number[] {
  return rows.map((r) => r[key]).filter((v): v is number => typeof v === "number");
}

export function sum(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) : null;
}
