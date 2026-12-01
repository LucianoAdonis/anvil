// How much context a benchmark suite needs, per scenario, and whether the loaded model has it.
// Same rule as anvil-core `bench::suite::context_needed`: (prompt + max output) plus 10% headroom,
// because prompts are sized at about 4 characters per token and real tokenizers differ.
import type { EngineKind, EngineModel, Scenario, Suite } from "../../lib/api";

/** Context one request of this scenario needs, in tokens. */
export function scenarioContext(sc: Pick<Scenario, "prompt_tokens" | "max_tokens">): number {
  return Math.floor(((sc.prompt_tokens + sc.max_tokens) * 11) / 10);
}

/** The largest per-request context in the suite (0 for an empty suite). */
export function suiteContext(suite: Suite): number {
  return suite.scenarios.reduce((m, sc) => Math.max(m, scenarioContext(sc)), 0);
}

/** 64 -> "64", 4096 -> "4K", 4646 -> "4.5K", 131072 -> "128K". */
export function tokensText(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1024;
  return `${Number.isInteger(k) ? k : k.toFixed(1)}K`;
}

/** A context to load a model with for this suite: what it needs, rounded up to 4K, at least 8K. */
export function loadContextFor(suite: Suite | undefined): number {
  const need = suite ? suiteContext(suite) : 0;
  return Math.max(8192, Math.ceil(need / 4096) * 4096);
}

/** Engines that split the loaded context between parallel slots (llama.cpp's server and those built on it). */
const SPLITS_CONTEXT: EngineKind[] = ["llamacpp", "llamaswap", "koboldcpp", "llamafile"];

export interface ContextCheck {
  /** The loaded context, when the engine reports it for a loaded model. */
  loaded: number | null;
  /** The suite's need per request. */
  needed: number;
  /** Scenarios whose requests do not fit the loaded context. */
  short: Scenario[];
  /** Concurrency is above 1 and the engine splits its context between slots. */
  splitNote: boolean;
}

/** Compare a suite with the selected model's loaded context. `loaded` is null when the engine
 * does not report one or the model is not loaded yet (it would load with its own default). */
export function checkContext(suite: Suite, model: EngineModel | undefined, kind: EngineKind | undefined): ContextCheck {
  const loaded = model?.loaded && model.context_length ? model.context_length : null;
  const short = loaded == null ? [] : suite.scenarios.filter((sc) => scenarioContext(sc) > loaded);
  const splitNote = !!kind && SPLITS_CONTEXT.includes(kind) && suite.scenarios.some((sc) => sc.concurrency > 1);
  return { loaded, needed: suiteContext(suite), short, splitNote };
}
