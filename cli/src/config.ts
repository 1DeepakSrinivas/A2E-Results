import { z } from "zod";

const judgeSchema = z.object({
  model: z.string().default(""),
  provider: z.string().default(""),
  max_tokens: z.number().int().positive().default(2048),
  timeout_seconds: z.number().positive().default(120),
  max_requests: z.number().int().positive().default(100),
  rubrics_dir: z.string().default("rubrics"),
  structured: z.enum(["output_config", "tool", "text"]).default("output_config"),
  base_url: z.string().default("https://openrouter.ai/api"),
  temperature: z.number().min(0).max(1).optional(),
}).strict();

export type JudgeConfig = z.infer<typeof judgeSchema>;

export async function loadJudgeConfig(path: string): Promise<JudgeConfig> {
  const file = Bun.file(path);
  if (!(await file.exists())) throw new Error(`judge config not found: ${path}`);
  const raw = Bun.TOML.parse(await file.text()) as Record<string, unknown>;
  const model = process.env.A2E_JUDGE_MODEL;
  const provider = process.env.A2E_JUDGE_PROVIDER;
  return judgeSchema.parse({
    ...(raw.judge as object | undefined),
    ...(model ? { model } : {}),
    ...(provider ? { provider } : {}),
  });
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing`);
  return value;
}
