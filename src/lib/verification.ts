// One guided sequence per installation. Only finished steps survive a restart.
// A job listener outlives the drawer so navigating away never loses a completed step.
import { useSyncExternalStore } from "react";
import { api, benchApi, preflightApi, type JobDoneEvent, type RepeatTarget, type VerificationRun } from "./api";
import { errorText } from "./format";
import { t } from "./i18n";

const key = "anvil.verification.1";
interface Plan {
  template: string;
  pause: number;
  runs: VerificationRun[];
  finished: number;
}
interface State {
  plan: Plan | null;
  job: number | null;
  starting: boolean;
  error: string;
  temporary: boolean;
}

function restore(): Plan | null {
  try {
    const p: Plan = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!p || !Number.isInteger(p.pause) || p.pause < 1 || p.pause > 600 ||
        typeof p.template !== "string" || !Number.isSafeInteger(p.finished) || p.finished <= 0 ||
        !Array.isArray(p.runs) || !p.runs.length || p.runs.length > 4 ||
        !p.runs.every((r) => typeof r.id === "string" && Number.isInteger(r.wait_s))) return null;
    return p;
  } catch { return null; }
}

let state: State = { plan: restore(), job: null, starting: false, error: "", temporary: false };
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export function useVerification() {
  return useSyncExternalStore(subscribe, () => state);
}

function patch(changes: Partial<State>) {
  state = { ...state, ...changes };
  if ("plan" in changes) {
    try {
      if (state.plan) localStorage.setItem(key, JSON.stringify(state.plan));
      else localStorage.removeItem(key);
      state.temporary = false;
    } catch { state.temporary = true; }
  }
  listeners.forEach((f) => f());
}

export function resetVerification() {
  if (state.job == null && !state.starting) patch({ plan: null, error: "" });
}

export function remaining(plan: Plan | null, now: number) {
  return plan && plan.runs.length < 4 ? Math.max(0, Math.ceil((plan.finished + plan.pause * 1000 - now) / 1000)) : 0;
}

// Do not open the ordinary single-repeat comparison for this job.
let lastJob: number | null = null;
export function guidedJob(id: number) { return id === lastJob || id === state.job; }

export async function startStep(template: string, pause: number, target: RepeatTarget, inspect: boolean, onStart: (id: number) => void) {
  const p = state.plan ?? { template, pause, runs: [], finished: 0 };
  if (state.starting || state.job != null || p.template !== template || p.pause !== pause ||
      !Number.isInteger(pause) || pause < 1 || pause > 600 || p.runs.length >= 4 || remaining(p, Date.now())) return;
  patch({ starting: true, error: "" });
  let stop: (() => void) | undefined;
  try {
    // Program inspection is a per-session choice. Do not persist names, PIDs, targets or ports.
    const [reading, programs] = await Promise.all([
      api.hardwareReading(false).catch(() => null),
      inspect ? preflightApi.check("llamacpp").catch(() => null) : null,
    ]);
    const sample = reading?.snapshot;
    const loads = sample?.adapters.flatMap((a) => a.load_pct == null ? [] : [a.load_pct]) ?? [];
    const before = {
      battery: sample?.battery ?? null, low_power: sample?.low_power ?? null,
      gpu_pct: loads.length ? Math.max(...loads) : null,
      cpu_cores: programs ? programs.total_cpu_pct / 100 : null,
      high_impact: programs ? programs.findings.filter((f) => f.impact === "high").length : null,
      wait_s: p.finished ? Math.floor((Date.now() - p.finished) / 1000) : 0,
    };
    let job: number | null = null;
    const early = new Map<number, JobDoneEvent>();
    function finish(e: JobDoneEvent) {
      if (e.kind !== "bench") return;
      if (job == null) { early.set(e.job, e); return; }
      if (job !== e.job || state.job !== job) return;
      stop?.();
      if (!e.ok || !e.value || e.value.includes(",") || p.runs.some((r) => r.id === e.value)) {
        patch({ job: null, error: e.message || t("This step was not saved. Check the setup and retry.") });
        return;
      }
      const step = { ...before, id: e.value };
      patch({ job: null, plan: { ...p, runs: [...p.runs, step], finished: Date.now() } });
    }
    stop = await api.onJobDone(finish);
    job = await benchApi.repeatStart(template, target);
    lastJob = job;
    patch({ job, starting: false });
    const done = early.get(job);
    early.clear();
    if (done) finish(done);
    else onStart(job);
  } catch (e) {
    stop?.();
    patch({ job: null, starting: false, error: errorText(e) });
  }
}
