import { useEffect, useRef, useState } from "react";
import { engineOpsApi, ENGINE_NAMES, type EngineKind, type ModelActionOutcome, type RunPlan, type RunTarget } from "../../lib/api";
import { errorText } from "../../lib/format";
import { getEngineSnapshot } from "../../lib/engineStatus";
import { followOutcome, outcomeLine, refusalAfter, refusalOf, withConsoleHint, type Refusal } from "../../lib/startOutcome";
import { DecisionNote, RefusalNote } from "./StartDecisionNote";
import { Button, Modal, Notice } from "../ui";
import { modelIntent, useGoTo } from "../../lib/nav";

/** Engines whose Run goes through the start guard, so a refused one can offer another port. */
const GUARDED: EngineKind[] = ["llamacpp", "mlxlm", "lmstudio"];

function sentence(t: string): string {
  const s = t.trim();
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

/** One click from a model to a loaded model: Anvil picks an installed engine that can serve it,
 * shows what it will run and what the start guard decided (start on which port, already served,
 * or refused with a free port), and runs it on confirmation. */
export default function RunModelButton({ target, label, size = "sm", variant }: { target: RunTarget; label: string; size?: "sm" | "md"; variant?: "primary" | "secondary" }) {
  const goTo = useGoTo();
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<RunPlan | null | undefined>(undefined);
  // The target as planned: with the port or Replace chosen after a refusal.
  const [planned, setPlanned] = useState<RunTarget>(target);
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [outcome, setOutcome] = useState<ModelActionOutcome | null>(null);
  const [after, setAfter] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  async function planFor(t: RunTarget) {
    setPlanned(t); setPlan(undefined); setError(null); setRefusal(null); setOutcome(null); setAfter(null);
    try { setPlan(await engineOpsApi.runPlan(t)); } catch (e) { setPlan(null); setError(errorText(e)); }
  }

  async function start() {
    setOpen(true);
    await planFor(target);
  }

  async function run() {
    if (!plan) return;
    setBusy(true); setError(null); setRefusal(null);
    try {
      const out = await engineOpsApi.run(planned);
      setOutcome(out);
      // A server of Anvil's that is starting: say so here if it stops before it is ready.
      void followOutcome(out.engine, out).then((r) => {
        if (!alive.current || (r !== "crashed" && r !== "timeout")) return;
        setAfter(getEngineSnapshot().timedOut.find((t) => t.kind === out.engine)?.message ?? `${ENGINE_NAMES[out.engine]} stopped before it was ready.`);
      });
    } catch (e) {
      const reason = errorText(e);
      const refused = GUARDED.includes(plan.engine)
        ? await refusalAfter({ engine: plan.engine, model: plan.model, port: planned.port ?? null, replace: !!planned.replace || plan.engine === "mlxlm" }, reason)
        : null;
      if (refused) setRefusal(refused);
      else setError(reason);
    } finally { setBusy(false); }
  }

  // "Use port N" and "Replace" plan again with that choice, so the command shown is the one that runs.
  const usePort = (port: number) => void planFor({ ...target, port });
  const replace = () => void planFor({ ...target, replace: true });
  const refusedPlan = refusalOf(plan?.decision);
  const said = outcome ? outcomeLine(outcome) : null;

  return (
    <>
      <Button size={size} variant={variant} icon="play" onClick={() => void start()} aria-label={`Run ${label}`} title="Load this model in an installed engine">Run</Button>
      {open && (
        <Modal title={`Run ${label}`} onClose={() => setOpen(false)} width={560}>
          <div className="stack">
            {error && <Notice tone="error">{error}</Notice>}
            {plan === undefined && !error && <p className="muted small">Choosing an engine...</p>}
            {plan === null && !error && (
              <Notice tone="warn">
                No installed engine can run this model yet. Install llama.cpp (any GGUF file), LM Studio or Ollama on the Engines page; an MLX folder needs MLX-LM on an Apple Silicon Mac.
                <div className="row" style={{ marginTop: 8 }}>
                  <Button size="sm" icon="engine" onClick={() => { setOpen(false); goTo("engines"); }}>Open Engines</Button>
                </div>
              </Notice>
            )}
            {plan && !outcome && (
              <>
                <p><strong>{ENGINE_NAMES[plan.engine]}</strong> <span className="muted">{sentence(plan.reason)}</span></p>
                {plan.decision && <DecisionNote decision={plan.decision} model busy={busy} onUsePort={usePort} onReplace={replace} />}
                {plan.steps.length > 0 && !refusedPlan ? (
                  <div className="stack" style={{ gap: 6 }}>
                    <span className="small subtle">Anvil will run:</span>
                    {plan.steps.map((s) => <div key={s} className="cmd">{s}</div>)}
                  </div>
                ) : !plan.decision ? (
                  <p className="small muted">Nothing to run: it is already loaded.</p>
                ) : null}
                {refusal && <RefusalNote refusal={refusal} busy={busy} onUsePort={usePort} onReplace={replace} />}
              </>
            )}
            {outcome && said && (
              <Notice tone={said.tone}>
                {sentence(said.text)}
                {outcome.base_url ? ` It answers at ${outcome.base_url}.` : ""}
                {said.detail && <> <span className="small">{said.detail}</span></>}
              </Notice>
            )}
            {after && <Notice tone="error">{withConsoleHint(after)}</Notice>}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <Button variant={outcome?.base_url ? "ghost" : "secondary"} onClick={() => setOpen(false)}>{outcome ? "Close" : "Cancel"}</Button>
              {/* The next step after a load: chat with it or measure it, with this engine and model chosen. */}
              {outcome?.base_url && said?.tone !== "error" && (
                <>
                  <Button icon="benchmarks" onClick={() => { setOpen(false); goTo("benchmarks", modelIntent({ engine_url: outcome.base_url!, model: outcome.model })); }}>Quick benchmark</Button>
                  <Button variant="primary" icon="chat" onClick={() => { setOpen(false); goTo("chat", modelIntent({ engine_url: outcome.base_url!, model: outcome.model })); }}>Chat with it</Button>
                </>
              )}
              {plan && !outcome && plan.steps.length > 0 && !refusedPlan && (
                <Button variant="primary" icon="play" loading={busy} onClick={() => void run()}>Run with {ENGINE_NAMES[plan.engine]}</Button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
