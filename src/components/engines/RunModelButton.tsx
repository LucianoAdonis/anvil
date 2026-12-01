import { useState } from "react";
import { engineOpsApi, ENGINE_NAMES, type ModelActionOutcome, type RunPlan, type RunTarget } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Modal, Notice } from "../ui";

/** One click from a model to a loaded model: Anvil picks an installed engine that can serve it,
 * shows what it will run, and runs it on confirmation. */
export default function RunModelButton({ target, label, size = "sm" }: { target: RunTarget; label: string; size?: "sm" | "md" }) {
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<RunPlan | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ModelActionOutcome | null>(null);
  const [busy, setBusy] = useState(false);

  async function start() {
    setOpen(true); setPlan(undefined); setError(null); setOutcome(null);
    try { setPlan(await engineOpsApi.runPlan(target)); } catch (e) { setPlan(null); setError(errorText(e)); }
  }

  async function run() {
    setBusy(true); setError(null);
    try { setOutcome(await engineOpsApi.run(target)); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <>
      <Button size={size} icon="play" onClick={() => void start()} aria-label={`Run ${label}`} title="Load this model in an installed engine">Run</Button>
      {open && (
        <Modal title={`Run ${label}`} onClose={() => setOpen(false)} width={560}>
          <div className="stack">
            {error && <Notice tone="error">{error}</Notice>}
            {plan === undefined && !error && <p className="muted small">Choosing an engine...</p>}
            {plan === null && !error && (
              <Notice tone="warn">No installed engine can run this model yet. Install llama.cpp (any GGUF file), LM Studio or Ollama on the Engines page; an MLX folder needs MLX-LM on an Apple Silicon Mac.</Notice>
            )}
            {plan && !outcome && (
              <>
                <p><strong>{ENGINE_NAMES[plan.engine]}</strong> <span className="muted">{plan.reason}.</span></p>
                {plan.steps.length > 0 ? (
                  <div className="stack" style={{ gap: 6 }}>
                    <span className="small subtle">Anvil will run:</span>
                    {plan.steps.map((s) => <div key={s} className="cmd">{s}</div>)}
                  </div>
                ) : (
                  <p className="small muted">Nothing to run: it is already loaded.</p>
                )}
              </>
            )}
            {outcome && (
              <Notice tone="success">
                {outcome.message}.{outcome.base_url ? ` Chat with it or benchmark it at ${outcome.base_url}.` : ""}
              </Notice>
            )}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <Button onClick={() => setOpen(false)}>{outcome ? "Close" : "Cancel"}</Button>
              {plan && !outcome && plan.steps.length > 0 && (
                <Button variant="primary" icon="play" loading={busy} onClick={() => void run()}>Run with {ENGINE_NAMES[plan.engine]}</Button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
