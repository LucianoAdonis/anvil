// Pure parts of "Before you run": which flagged programs belong to the engines being tested.
// The scan itself runs once (and on "Check again"), not on every engine change; the page then
// sets aside the servers of the engines it is about to test, so changing the engine or queueing
// runs on several engines never rescans.
import type { EngineKind, Preflight, PreflightFinding } from "../../lib/api";
import { t } from "../../lib/i18n";

/** Process names of each engine's own server, matched like the scan does (lowercase, contains).
 * Kept in step with `bench_preflight` in src-tauri. */
export const ENGINE_PROCESSES: Partial<Record<EngineKind, string[]>> = {
  lmstudio: ["lm studio", "lms", "llmster", "llama-server"],
  llamacpp: ["llama-server", "llama-swap"],
  ollama: ["ollama"],
  strata: ["strata"],
  mlxlm: ["mlx_lm"],
};

function base(name: string): string {
  return name.toLowerCase().replace(/\.exe$/, "");
}

/** True when a flagged program is the server of one of the engines being tested. */
export function isTestedEngine(f: PreflightFinding, tested: EngineKind[]): boolean {
  const n = base(f.name);
  // Strata runs part of its work in a Python process.
  if (tested.includes("strata") && n.startsWith("python")) return true;
  if (f.kind !== "llm_server") return false;
  return tested.some((k) => (ENGINE_PROCESSES[k] ?? []).some((p) => n.includes(p)));
}

export interface PreflightView {
  /** Programs that may skew the run, heaviest first (as the scan sorted them). */
  findings: PreflightFinding[];
  /** Servers of the engines being tested, set aside. */
  tested: PreflightFinding[];
  high: number;
  tone: "bad" | "warn" | "ok";
  label: string;
}

export function preflightView(data: Preflight, tested: EngineKind[]): PreflightView {
  const testedF = data.findings.filter((f) => isTestedEngine(f, tested));
  const findings = data.findings.filter((f) => !isTestedEngine(f, tested));
  const high = findings.filter((f) => f.impact === "high").length;
  const tone = high > 0 ? "bad" : findings.length > 0 ? "warn" : "ok";
  const label = high > 0 ? t("Close programs first") : findings.length > 0 ? t("Minor noise") : t("Ready");
  return { findings, tested: testedF, high, tone, label };
}

/** One line for the collapsed card. */
export function preflightSummary(v: PreflightView): string {
  if (v.findings.length === 0) return t("Nothing running that would skew a benchmark.");
  const n = v.findings.length;
  if (v.high > 0) return v.high === 1 ? n > v.high ? t("{high} program will likely change the results, {n} more may add noise.", { high: v.high, n: n - v.high }) : t("{high} program will likely change the results.", { high: v.high }) : n > v.high ? t("{high} programs will likely change the results, {n} more may add noise.", { high: v.high, n: n - v.high }) : t("{high} programs will likely change the results.", { high: v.high });
  return n === 1 ? t("{n} program may add a little noise.", { n }) : t("{n} programs may add a little noise.", { n });
}

/** What "Before you run" says about the download queue: nothing when it is idle; downloads
 * that will wait (Settings: pause downloads while a benchmark runs); or downloads that will
 * slow the run when that setting is off. */
export function downloadsNote(items: { state: string }[], pauseDuringBench: boolean): { tone: "info" | "warn"; text: string } | null {
  const n = items.filter((i) => i.state === "running" || i.state === "queued").length;
  if (n === 0) return null;
  const what = n === 1 ? t("1 download is") : t("{n} downloads are", { n });
  return pauseDuringBench
    ? { tone: "info", text: n === 1 ? t("{what} in the queue. It waits while the benchmark runs and starts again after it.", { what }) : t("{what} in the queue. They wait while the benchmark runs and start again after it.", { what }) }
    : { tone: "warn", text: n === 1 ? t("{what} in the queue and will slow this benchmark. Pause it in the downloads panel, or turn on \"Pause downloads while a benchmark runs\" in Settings.", { what }) : t("{what} in the queue and will slow this benchmark. Pause them in the downloads panel, or turn on \"Pause downloads while a benchmark runs\" in Settings.", { what }) };
}
