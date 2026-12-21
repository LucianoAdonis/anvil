// Monogram and colour for each engine kind, for places that have only the kind
// (profiles, results, health). The engine catalog carries its own values.
const META: Record<string, { monogram: string; color: string }> = {
  lmstudio: { monogram: "LM", color: "#4f46e5" },
  llamacpp: { monogram: "LC", color: "#0f766e" },
  ollama: { monogram: "OL", color: "#334155" },
  strata: { monogram: "ST", color: "#b45309" },
  openai: { monogram: "AI", color: "#3d6a8a" },
  koboldcpp: { monogram: "KC", color: "#9a3412" },
  llamafile: { monogram: "LF", color: "#be185d" },
  llamaswap: { monogram: "LS", color: "#0e7490" },
  mlxlm: { monogram: "MX", color: "#1f2937" },
  vllm: { monogram: "VL", color: "#1d4ed8" },
  sglang: { monogram: "SG", color: "#7c3aed" },
  tabbyapi: { monogram: "TA", color: "#a16207" },
  textgen: { monogram: "TG", color: "#15803d" },
  jan: { monogram: "JN", color: "#2563eb" },
  localai: { monogram: "LA", color: "#0369a1" },
  lemonade: { monogram: "LE", color: "#ca8a04" },
  gpt4all: { monogram: "G4", color: "#059669" },
  msty: { monogram: "MS", color: "#6d28d9" },
  basalt: { monogram: "BA", color: "#44403c" },
  magnitude: { monogram: "MG", color: "#0369a1" },
};

const BY_NAME: Record<string, string> = {
  "lm studio": "lmstudio",
  "llama.cpp": "llamacpp",
  ollama: "ollama",
  strata: "strata",
  koboldcpp: "koboldcpp",
  "llama-swap": "llamaswap",
  "mlx-lm": "mlxlm",
  "text-generation-webui": "textgen",
  "lemonade server": "lemonade",
  "msty studio": "msty",
};

/** Normalise a kind id or display name ("LM Studio") to the kind id ("lmstudio"). */
export function kindId(nameOrId: string): string {
  const lower = nameOrId.toLowerCase();
  return META[lower] ? lower : BY_NAME[lower] ?? lower;
}

/** Monogram, colour and kind id; spread into `<EngineIcon {...meta} />` to get the engine's
 * logo where one ships (src/assets/engines) and the monogram otherwise. */
export function engineMeta(kindOrName: string): { monogram: string; color: string; kind: string } {
  const kind = kindId(kindOrName);
  return { ...(META[kind] ?? { monogram: kindOrName.slice(0, 2).toUpperCase(), color: "#3d6a8a" }), kind };
}
