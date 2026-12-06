// Jumping between related pages with a prefilled state, for example from a profile to Optimize
// with its engine and model, or from Engines to that engine's profiles. App.tsx provides goTo;
// pages read what was sent with takeIntent(page) (src/lib/intents.ts).
import { createContext, useContext } from "react";
import type { EngineKind, OptimizeGoal } from "./api";

export type GoTo = (page: string, intent?: string) => void;

export const NavContext = createContext<GoTo>(() => {});

export function useGoTo(): GoTo {
  return useContext(NavContext);
}

/** What Optimize is opened with. `profile` is the profile it came from, for the way back. */
export interface OptimizePrefill {
  engine?: EngineKind;
  model?: string;
  goal?: OptimizeGoal;
  agents?: number | null;
  context?: number | null;
  profile?: string;
}

export const optimizeIntent = (p: OptimizePrefill) => `prefill:${JSON.stringify(p)}`;

export function parseOptimizeIntent(intent: string | null): OptimizePrefill | null {
  if (!intent?.startsWith("prefill:")) return null;
  try {
    return JSON.parse(intent.slice("prefill:".length)) as OptimizePrefill;
  } catch {
    return null;
  }
}

/** Profiles page: open one profile (`select:<name>`), or show one engine (`engine:<kind>`). */
export const selectProfileIntent = (name: string) => `select:${name}`;
export const engineProfilesIntent = (kind: EngineKind) => `engine:${kind}`;

/**
 * Chat and Benchmarks: open with one running engine and model chosen (`model:<json>`), as Home's
 * row actions do. Held in memory only, never stored with a result.
 */
export interface ModelPick {
  engine_url: string;
  model: string;
}

export const modelIntent = (p: ModelPick) => `model:${JSON.stringify(p)}`;

export function parseModelIntent(intent: string | null): ModelPick | null {
  if (!intent?.startsWith("model:")) return null;
  try {
    const v = JSON.parse(intent.slice("model:".length)) as Partial<ModelPick> | null;
    return v && typeof v.engine_url === "string" && typeof v.model === "string" ? { engine_url: v.engine_url, model: v.model } : null;
  } catch {
    return null;
  }
}
