// Monogram and colour for each engine kind, for places that have only the kind
// (profiles, results, health). The engine catalog carries its own values.
const META: Record<string, { monogram: string; color: string }> = {
  lmstudio: { monogram: "LM", color: "#4f46e5" },
  llamacpp: { monogram: "LC", color: "#0f766e" },
  ollama: { monogram: "OL", color: "#334155" },
  strata: { monogram: "ST", color: "#b45309" },
  openai: { monogram: "AI", color: "#3d6a8a" },
};

const BY_NAME: Record<string, string> = {
  "lm studio": "lmstudio",
  "llama.cpp": "llamacpp",
  ollama: "ollama",
  strata: "strata",
};

/** Normalise a kind id or display name ("LM Studio") to the kind id ("lmstudio"). */
export function kindId(nameOrId: string): string {
  const lower = nameOrId.toLowerCase();
  return META[lower] ? lower : BY_NAME[lower] ?? lower;
}

export function engineMeta(kindOrName: string): { monogram: string; color: string } {
  return META[kindId(kindOrName)] ?? { monogram: kindOrName.slice(0, 2).toUpperCase(), color: "#3d6a8a" };
}
