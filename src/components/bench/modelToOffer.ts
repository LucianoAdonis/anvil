// Which of an engine's models the Benchmarks page selects when nobody picked one.
import type { EngineModel, EngineRun } from "../../lib/api";
import { sameServer } from "./startLogic";

/** The model in memory that Anvil started last, else the first one in memory, else the first
 * listed. A server can hold several models (the llama.cpp router, LM Studio) and lists them in its
 * own order, so the first one loaded is often not the one the user just started. */
export function modelToOffer(models: EngineModel[], baseUrl: string, runs: EngineRun[]): EngineModel | undefined {
  const loaded = models.filter((m) => m.loaded);
  if (loaded.length > 1) {
    const mine = runs
      .filter((r) => r.state === "running" && r.started_at && sameServer(r.base_url, baseUrl))
      .sort((a, b) => Date.parse(b.started_at!) - Date.parse(a.started_at!));
    for (const r of mine) {
      const m = loaded.find((x) => r.loaded_models.includes(x.id));
      if (m) return m;
    }
  }
  return loaded[0] ?? models[0];
}
