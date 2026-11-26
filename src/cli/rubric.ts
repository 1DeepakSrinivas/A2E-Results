import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { canonicalHash, type Row } from "./util";

export const SCALE = 4;

const rubricFile = z.object({
  name: z.string().min(1),
  version: z.number().int(),
  instructions: z.string(),
  guidance: z.string(),
  verdict: z.object({
    fail_below: z.number().int(),
    pass_total: z.number().int(),
    pass_each: z.number().int(),
  }).strict(),
  dimensions: z.array(z.object({
    name: z.string().min(1),
    descriptors: z.array(z.string()).length(SCALE + 1),
  }).strict()).min(1),
}).strict();

export type RubricData = z.infer<typeof rubricFile>;

export interface Assessment {
  total: number;
  maximum: number;
  verdict: "pass" | "partial" | "fail" | "unscored";
  assessment: Row;
  /** Evidence ids the judge cited that are not in the packet; they were dropped. */
  unknown_evidence_ids: string[];
}

export class Rubric {
  constructor(readonly data: RubricData) {
    const t = data.verdict;
    const names = new Set(data.dimensions.map((d) => d.name));
    if (names.size !== data.dimensions.length) throw new Error(`rubric ${data.name} repeats a dimension`);
    if (t.fail_below > t.pass_total || t.pass_total > this.maximum || t.pass_each > SCALE) {
      throw new Error(`rubric ${data.name} has invalid dimensions or thresholds`);
    }
  }

  static async load(path: string): Promise<Rubric> {
    const rubric = new Rubric(rubricFile.parse(Bun.TOML.parse(await Bun.file(path).text())));
    if (basename(path, ".toml") !== rubric.name) {
      throw new Error(`rubric ${rubric.name} must be saved as ${rubric.name}.toml`);
    }
    return rubric;
  }

  static async loadDir(dir: string): Promise<Map<string, Rubric>> {
    const out = new Map<string, Rubric>();
    for (const file of await readdir(dir)) {
      if (!file.endsWith(".toml")) continue;
      const rubric = await Rubric.load(join(dir, file));
      out.set(rubric.name, rubric);
    }
    return out;
  }

  get name() {
    return this.data.name;
  }
  get maximum() {
    return SCALE * this.data.dimensions.length;
  }
  get label() {
    return `${this.data.name}-v${this.data.version}`;
  }
  get hash() {
    return canonicalHash(this.data);
  }

  prompt(): string {
    let table = "| Dimension | 0 | 1 | 2 | 3 | 4 |\n|---|---|---|---|---|---|\n";
    for (const d of this.data.dimensions) table += `| ${d.name} | ${d.descriptors.join(" | ")} |\n`;
    return `${this.data.instructions.trim()}\n${table}\n${this.data.guidance.trim()}`;
  }

  // JSON Schema for the judge response
  schema(): Row {
    const names = this.data.dimensions.map((d) => d.name);
    const dimension = {
      type: "object",
      properties: {
        score: { type: "integer", minimum: 0, maximum: SCALE },
        reason: { type: "string" },
        evidence_ids: { type: "array", items: { type: "string" } },
      },
      required: ["score", "reason", "evidence_ids"],
      additionalProperties: false,
    };
    return {
      type: "object",
      properties: {
        dimensions: {
          type: "object",
          properties: Object.fromEntries(names.map((n) => [n, dimension])),
          required: names,
          additionalProperties: false,
        },
        unsupported_claims: {
          type: "array",
          items: {
            type: "object",
            properties: { claim: { type: "string" }, reason: { type: "string" }, central: { type: "boolean" } },
            required: ["claim", "reason", "central"],
            additionalProperties: false,
          },
        },
        insufficient_evidence: { type: "boolean" },
        insufficient_evidence_reason: { type: "string" },
      },
      required: ["dimensions", "unsupported_claims", "insufficient_evidence", "insufficient_evidence_reason"],
      additionalProperties: false,
    };
  }

  private validator() {
    const dimension = z.object({
      score: z.number().int().min(0).max(SCALE),
      reason: z.string(),
      evidence_ids: z.array(z.string()),
    }).strict();
    return z.object({
      dimensions: z.object(
        Object.fromEntries(this.data.dimensions.map((d) => [d.name, dimension])),
      ).strict(),
      unsupported_claims: z.array(z.object({
        claim: z.string(),
        reason: z.string(),
        central: z.boolean(),
      }).strict()),
      insufficient_evidence: z.boolean(),
      insufficient_evidence_reason: z.string(),
    }).strict();
  }

  // Schema validation, evidence-id checks, and the rubric verdict
  assess(response: unknown, packet: Row): Assessment {
    const parsed = this.validator().safeParse(response);
    if (!parsed.success) throw new Error(`invalid judge response: ${z.prettifyError(parsed.error)}`);
    const value = parsed.data;
    const ids = new Set<string>(
      (Array.isArray(packet.evidence) ? packet.evidence : [])
        .map((e: Row) => e?.source_id)
        .filter((id: unknown): id is string => typeof id === "string"),
    );
    const scores: number[] = [];
    const unknown = new Set<string>();
    for (const d of this.data.dimensions) {
      const item = value.dimensions[d.name];
      if (!item.reason.trim()) throw new Error("judge omitted score explanation");
      // A wrong id is dropped and recorded rather than discarding the whole verdict
      for (const id of item.evidence_ids) if (!ids.has(id)) unknown.add(id);
      item.evidence_ids = item.evidence_ids.filter((id) => ids.has(id));
      scores.push(item.score);
    }
    const total = scores.reduce((a, b) => a + b, 0);
    const central = value.unsupported_claims.some((c) => c.central);
    const t = this.data.verdict;
    let verdict: Assessment["verdict"];
    if (value.insufficient_evidence) verdict = "unscored";
    else if (central || total < t.fail_below) verdict = "fail";
    else if (total >= t.pass_total && scores.every((s) => s >= t.pass_each)) verdict = "pass";
    else verdict = "partial";
    return { total, maximum: this.maximum, verdict, assessment: value, unknown_evidence_ids: [...unknown] };
  }
}
