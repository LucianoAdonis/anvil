import { t } from "./i18n";
import { autoValue, type BenchResult } from "./api";

// Timing marks for benchmark results, the way a timing screen marks lap times.
//
// Only like-for-like runs race: the same model, suite and run type, requested and observed
// thinking, parallel slots and machine. Within a race, among the valid results:
// - "best" (purple) is the fastest chat decode;
// - "pb" (green) is an engine's own best, when it is not the fastest;
// - "slow" (yellow) is slower than that engine's own best.
// Noisy results race for nothing and get no mark; invalid results are struck, never removed.
// A race needs at least two valid results, so a lone run carries no colour at all.

export type Mark = "best" | "pb" | "slow";

export interface Timing {
  mark: Mark | null;
  /** An invalid result: shown struck through, in place. */
  struck: boolean;
  /** Valid results with a chat decode figure in the same race, this one included. */
  field: number;
  /** Tokens per second behind the race's best (0 for the best); null when unmarked. */
  gap: number | null;
}

/** The figure a race is run on: the chat scenario's median decode speed, in tokens per second. */
export function chatDecode(r: BenchResult): number | null {
  const v = r.scenarios.find((s) => s.id === "chat")?.decode_tps.median;
  return v != null && Number.isFinite(v) && v > 0 ? v : null;
}

/** Prefer reported slots, including the legacy snapshot before provenance existed.
 *  Otherwise use the snapshot's assumption, then the saved profile. Auto is unknown. */
export function slotsOf(r: BenchResult): number | null {
  const s = r.engine_state;
  const provenance = s?.provenance?.slots;
  if (s?.parallel != null && (provenance === "engine" || !provenance)) return s.parallel;
  return s?.assumed?.parallel ?? autoValue(r.profile?.parallel);
}

/** Results with equal keys are like for like and may race. */
export function raceKey(r: BenchResult): string {
  const machine = r.hardware ? `${r.hardware.gpus.join("+")}|${r.hardware.cpu}|${r.hardware.ram_gb}` : "?";
  // Legacy runs without observations can only match other unobserved runs.
  const requested = r.thinking_requested || r.thinking || "default";
  const observed = r.thinking_observed?.state || "unknown";
  const chat = r.scenarios.find(s => s.id === "chat");
  return [r.model, r.suite, r.run_type ?? "suite", requested, observed, slotsOf(r) ?? "?", machine,
    chat?.concurrency, chat?.prompt_tokens_target, chat?.max_tokens].join("\u001f");
}

/** Marks for every result, by result id. */
export function timings(results: BenchResult[]): Map<string, Timing> {
  const out = new Map<string, Timing>();
  const races = new Map<string, { r: BenchResult; v: number }[]>();
  for (const r of results) {
    out.set(r.id, { mark: null, struck: r.validity === "invalid", field: 0, gap: null });
    const v = chatDecode(r);
    // Mixed runs may have used thinking on different requests, even within one suite.
    if (r.validity !== "valid" || r.thinking_observed?.state === "mixed" || v == null) continue;
    if (r.thinking_requested && r.thinking_requested !== r.thinking) continue;
    const chat = r.scenarios.find(s => s.id === "chat");
    if (chat?.errors?.length || (chat?.ended_early ?? 0) > 0) continue;
    const key = raceKey(r);
    const race = races.get(key) ?? [];
    race.push({ r, v });
    races.set(key, race);
  }
  for (const race of races.values()) {
    const best = Math.max(...race.map((e) => e.v));
    const engineBest = new Map<string, number>();
    for (const e of race) engineBest.set(e.r.engine, Math.max(engineBest.get(e.r.engine) ?? 0, e.v));
    for (const e of race) {
      const t = out.get(e.r.id)!;
      t.field = race.length;
      if (race.length < 2) continue;
      t.mark = e.v >= best ? "best" : e.v >= engineBest.get(e.r.engine)! ? "pb" : "slow";
      t.gap = best - e.v;
    }
  }
  return out;
}

/** The CSS class for a timing (`t-best`, `t-pb`, `t-slow`, `t-struck`), or "" for none. */
export function markClass(t: Timing | undefined): string {
  if (!t) return "";
  if (t.struck) return "t-struck";
  return t.mark ? `t-${t.mark}` : "";
}

/** A short spoken name for a mark, for titles and screen readers. */
export function markLabel(timing: Timing | undefined): string | undefined {
  if (!timing) return undefined;
  if (timing.struck) return t("invalid run, not ranked");
  if (timing.mark === "best") return t("fastest like-for-like run on this machine");
  if (timing.mark === "pb") return t("this engine's best like-for-like run");
  if (timing.mark === "slow") return t("slower than this engine's best like-for-like run");
  return undefined;
}
