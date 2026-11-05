import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

// Loads the repo root .env into process.env; variables already set are kept and a missing file is skipped
try {
  const text = readFileSync(join(import.meta.dir, "../../.env"), "utf8");
  for (const [key, value] of Object.entries(parseEnv(text))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
} catch {}
