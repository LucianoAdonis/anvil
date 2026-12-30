// What a start did, or would do, worded the same way on every start path: the Engines Launch
// dialog and cards, a profile's Start, Run on a model, Load or Start in a models drawer, Chat and
// Benchmarks. The decision itself is made in Rust before anything is spawned (anvil-core
// `engines::start_guard`, through `engine_preflight` and every start command); this module only
// words it, and finds the "Use port N" and "Replace" choices after a refusal.
import { t } from "./i18n";
import { api, type EngineKind, type ModelActionOutcome, type StartDecision, type StartedEngine, type StartPreflightRequest } from "./api";
import { refreshEngines, trackStartDetailed, type StartSettled } from "./engineStatus";
import { runName } from "./format";

export type NoteTone = "info" | "success" | "warn" | "error";

export interface NoteLine {
  tone: NoteTone;
  text: string;
  /** Facts the start guard added (settings that did not apply, why a port moved). */
  detail: string | null;
}

/** A refused start: why, a port that is free right now, and whether Replace can stop what is in
 *  the way (Anvil started it). */
export interface Refusal {
  reason: string;
  suggestedPort: number | null;
  canReplace: boolean;
}

function portIn(url: string): number | null {
  const m = /:(\d+)(?:\/|$)/.exec(url);
  return m ? Number(m[1]) : null;
}

/** The port a decision starts on or reaches; null for a refusal. Pure. */
export function decisionPort(d: StartDecision): number | null {
  switch (d.action) {
    case "start":
    case "replace":
      return d.port;
    case "reuse":
    case "load":
      return portIn(d.base_url);
    default:
      return null;
  }
}

function by(owner: string | null): string {
  return owner ? t("started by Anvil") : t("started outside Anvil");
}

/** The sentences of a start guard note after its first one, which the line already says in
 *  other words: settings that did not apply, a port the profile named. Pure. */
export function noteExtra(note: string | null | undefined): string | null {
  const parts = (note ?? "").trim().split(/(?<=\.)\s+(?=[A-Z])/);
  const rest = parts.slice(1).join(" ").trim();
  return rest || null;
}

/**
 * One line for what a start would do, before it runs: start on which port, use what already
 * runs, load into the running server, stop Anvil's run first, or a refusal with its reason.
 * `model`: a model was asked for (says "serving this model" instead of "running"). Pure.
 */
export function decisionLine(d: StartDecision, opts: { model?: boolean } = {}): NoteLine {
  switch (d.action) {
    case "start":
      return { tone: "info", text: t("Will start on :{port}.", { port: d.port }), detail: d.note ?? null };
    case "reuse": {
      const port = decisionPort(d);
      return { tone: "success", text: opts.model
        ? t("Already serving this model on :{port} ({owner}). Nothing new starts.", { port: port ?? "?", owner: by(d.owner) })
        : t("Already running on :{port} ({owner}). Nothing new starts.", { port: port ?? "?", owner: by(d.owner) }), detail: noteExtra(d.note) };
    }
    case "load":
      return { tone: "info", text: t("Will load into the running server on :{port} ({owner}).", { port: decisionPort(d) ?? "?", owner: by(d.owner) }), detail: noteExtra(d.note) };
    case "replace":
      return { tone: "warn", text: t("Will stop {stop} first, then start on :{port}.", { stop: runName(d.stop), port: d.port }), detail: null };
    case "refuse":
      return { tone: "warn", text: d.reason, detail: null };
  }
}

/** The refusal in a decision, or null. Pure. */
export function refusalOf(d: StartDecision | null | undefined): Refusal | null {
  return d?.action === "refuse" ? { reason: d.reason, suggestedPort: d.suggested_port, canReplace: d.can_replace } : null;
}

const NOTHING_STARTED = /nothing (new )?(was|is) (started|loaded)|nothing new starts/i;

/**
 * What to say after a start command returned: plainly that nothing was started when the engine
 * already served what was asked (`reused`), else the guard's note (a port that moved, a load
 * into a running server, settings that did not apply), or nothing to add. Pure.
 */
export function startedLine(s: Pick<StartedEngine, "reused" | "note">): NoteLine | null {
  const note = s.note?.trim() || null;
  if (s.reused) {
    const text = note ?? t("It was already running.");
    return { tone: "info", text: NOTHING_STARTED.test(text) ? text : t("Nothing was started. {n}", { n: text }), detail: null };
  }
  return note ? { tone: "info", text: note, detail: null } : null;
}

/** What to say after a load or run (`model_load`, `model_run`): its message, saying plainly that
 *  nothing was started when it was already served, and the guard's note when it adds to it. Pure. */
export function outcomeLine(o: Pick<ModelActionOutcome, "message" | "reused" | "note">): NoteLine {
  const message = o.message.trim();
  const text = o.reused && !NOTHING_STARTED.test(message) ? t("Nothing was started. {message}", { message }) : message;
  const note = o.note?.trim() || null;
  const same = (a: string, b: string) => a.replace(/\.$/, "") === b.replace(/\.$/, "");
  const detail = note && !same(note, message) ? note : null;
  return { tone: o.reused ? "info" : "success", text, detail };
}

/** A start's failure with where to look next, unless it already says so. Pure. */
export function withConsoleHint(message: string): string {
  const m = message.trim();
  return /console/i.test(m) ? m : t("{m} Its console is on the Engines page.", { m });
}

/** Engines whose server serves the one model it was started with; a start of theirs is ready
 *  when it reports that model. */
const SERVES_ONE: EngineKind[] = ["llamacpp", "koboldcpp", "llamafile", "mlxlm"];

/**
 * After a load or Run returned: nothing to wait for when it reused what runs; for an engine whose
 * start is a new server of Anvil's (llama.cpp, MLX-LM), follow that run until it is ready, crashes
 * or times out, so every view shows "Starting" meanwhile; otherwise refresh the shared state.
 */
export function followOutcome(kind: EngineKind, o: Pick<ModelActionOutcome, "reused" | "key" | "base_url" | "model">): Promise<StartSettled> {
  if (o.reused || !o.key || !SERVES_ONE.includes(kind)) {
    void refreshEngines({ force: true });
    return Promise.resolve({ result: "ready" });
  }
  return trackStartDetailed(kind, { key: o.key, baseUrl: o.base_url, wantModel: true, model: o.model }).done;
}

/** The model a start is ready with, for matching what its server reports: the file or folder for
 *  engines that serve one model, an LM Studio key only for a quick load (a profile's load is
 *  named after the profile), else none. Pure. */
export function readyModel(kind: EngineKind, model: string | null | undefined, quick: boolean): string | null {
  const m = model?.trim() || null;
  if (SERVES_ONE.includes(kind)) return m;
  return kind === "lmstudio" && quick ? m : null;
}

/**
 * After a start failed: ask the start guard again, and when it refuses that start, return why,
 * with the free port it offers and whether Replace applies. `reason` is the error the start gave
 * (what actually happened). Null when the failure was something else.
 */
export async function refusalAfter(req: StartPreflightRequest, reason: string): Promise<Refusal | null> {
  try {
    const pf = await Promise.resolve().then(() => api.enginePreflight(req));
    const r = refusalOf(pf);
    return r ? { ...r, reason: reason.trim() || r.reason } : null;
  } catch {
    return null;
  }
}
