import { afterEach, expect, test } from "bun:test";
import { Client } from "../../src/cli/client";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function capture() {
  const seen: { method?: string; auth?: string }[] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    seen.push({ method: init.method, auth: (init.headers as Record<string, string>).authorization });
    return new Response("{}");
  }) as typeof fetch;
  return seen;
}

test("reads use the read token and writes use the write token", async () => {
  const seen = capture();
  const client = new Client("http://x", "r", "w");
  await client.get("/v1/studies");
  await client.post("/v1/judgments", {});
  await client.put("/v1/studies/s/judge_config", {});
  expect(seen.map((s) => s.auth)).toEqual(["Bearer r", "Bearer w", "Bearer w"]);
});

test("a write without a write token fails before any request", async () => {
  const seen = capture();
  const client = new Client("http://x", "r");
  await expect(client.post("/v1/judgments", {})).rejects.toThrow("WRITE_TOKEN is missing");
  expect(seen).toHaveLength(0);
});
