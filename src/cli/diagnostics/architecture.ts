import type { Row } from "../util";

const profiles = [
  {
    ids: ["functiongemma-270m", "google/functiongemma-270m-it"],
    name: "FunctionGemma 270M",
    architecture:
      "270M parameters; Gemma 3 text transformer architecture; specialized function-calling training and chat format.",
    implications:
      "Test whether tool-format or multi-turn failures dominate despite a small memory footprint. The publisher recommends task-specific fine-tuning; general dialogue performance is not the training objective.",
    source: "https://ai.google.dev/gemma/docs/functiongemma/model_card",
  },
  {
    ids: ["qwen3-0.6b", "qwen/qwen3-0.6b"],
    name: "Qwen3 0.6B",
    architecture:
      "Dense causal transformer; 0.6B parameters, 28 layers; grouped-query attention with 16 query and 8 KV heads; 32,768-token model context.",
    implications:
      "Test cache and prefill scaling with context length. Thinking and non-thinking settings can change output length; inspect the recorded template and token counts before attributing latency to architecture.",
    source: "https://huggingface.co/Qwen/Qwen3-0.6B",
  },
  {
    ids: [
      "lfm2.5-1.2b-instruct-qad",
      "lfm2.5-1.2b-instruct",
      "liquidai/lfm2.5-1.2b-instruct",
    ],
    name: "LFM2.5 1.2B Instruct",
    architecture:
      "Hybrid sequence model; 1.17B parameters, 16 layers: 10 double-gated convolution blocks and 6 grouped-query attention blocks; 32,768-token model context; vocabulary 65,536.",
    implications:
      "Test prefill, decode and memory separately. Convolution and attention have different state and runtime requirements; fewer attention blocks alone do not establish lower task latency. Quantization and backend support remain separate factors.",
    source: "https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct",
  },
];
export function architecture(model: string, definition: Row) {
  const artifact = definition.artifacts?.[model] ?? {};
  const metadata = artifact.model ?? {};
  const id = String(metadata.id ?? model).toLowerCase();
  const profile = profiles.find(
    (p) => p.ids.includes(id) || p.ids.includes(model.toLowerCase()),
  );
  return {
    model,
    profile: profile ?? null,
    match: profile
      ? "Reference family matched by recorded identifier; not binary architecture verification"
      : "No sourced profile for this identifier",
    metadata,
    sha256: artifact.sha256 ?? metadata.sha256 ?? null,
    runtime: {
      device: definition.device,
      arch: definition.arch,
      ...definition.runtime,
    },
    verifiedOn: "2026-11-12",
  };
}
