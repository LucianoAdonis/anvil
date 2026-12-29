import { t } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { engineOpsApi, ENGINE_NAMES, type EngineKind, type ModelActionOutcome, type RunPlan, type RunTarget } from "../../lib/api";
import { getEngineSnapshot } from "../../lib/engineStatus";
import { firstLocalChat } from "../../lib/recommend";
import { errorText } from "../../lib/format";
import { followOutcome, outcomeLine, refusalAfter, refusalOf, withConsoleHint, type Refusal } from "../../lib/startOutcome";
import { DecisionNote, RefusalNote } from "./StartDecisionNote";
import { Button, Modal, Notice } from "../ui";
import { modelIntent, useGoTo } from "../../lib/nav";
import { useExperience } from "../../lib/experience";

/** Engines whose Run goes through the start guard, so a refused one can offer another port. */
const GUARDED: EngineKind[] = ["llamacpp", "mlxlm", "lmstudio"];

function sentence(t: string): string {
  const s = t.trim();
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

interface Props {
  target: RunTarget;
  label: string;
  size?: "sm" | "md";
  variant?: "primary" | "secondary";
  onOpenChange?: (open: boolean) => void;
  onLeave?: () => void;
}

/** Plan before confirmation. Keep actual commands and side effects visible, with raw API
 * requests available on demand. Only offer Chat once the load has settled. */
export default function RunModelButton({ target, label, size = "sm", variant, onOpenChange, onLeave }: Props) {
  const goTo = useGoTo();
  const { showBasics, isExpert } = useExperience();
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<RunPlan | null | undefined>(undefined);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [planned, setPlanned] = useState<RunTarget>(target);
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [outcome, setOutcome] = useState<ModelActionOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const chatButton = useRef<HTMLButtonElement>(null);

  async function planFor(t: RunTarget) {
    const id = ++request.current;
    setPlanned(t); setPlan(undefined); setLoadedUrl(null); setError(null); setRefusal(null); setOutcome(null);
    try {
      const next = await engineOpsApi.runPlan(t);
      if (id !== request.current) return;
      // LM Studio's local listing can report a loaded model without an HTTP address.
      // Only preselect a matching server we actually detected. Never guess its port.
      if (next?.engine === "lmstudio" && !next.steps.length && !next.decision) {
        const servers = getEngineSnapshot().detected?.filter((e) => e.kind === next.engine) ?? [];
        setLoadedUrl(firstLocalChat(servers, next.model)?.engine.base_url ?? null);
      }
      setPlan(next);
    } catch (e) {
      if (id === request.current) { setPlan(null); setError(errorText(e)); }
    }
  }

  function start() {
    setOpen(true);
    onOpenChange?.(true);
    if (!busy) void planFor(target);
  }

  function close() {
    ++request.current;
    setOpen(false);
    onOpenChange?.(false);
  }

  function leave(page: string, intent?: string) {
    close();
    onLeave?.();
    goTo(page, intent);
  }

  async function run() {
    if (!plan || busy) return;
    setBusy(true); setError(null); setRefusal(null);
    try {
      const out = await engineOpsApi.run(planned);
      setOutcome(out);
      const settled = await followOutcome(out.engine, out);
      if (settled.result !== "ready") {
        setError(withConsoleHint(settled.message ?? t("{engine} stopped before it was ready.", { engine: ENGINE_NAMES[out.engine] })));
      }
    } catch (e) {
      const reason = errorText(e);
      const refused = GUARDED.includes(plan.engine)
        ? await refusalAfter({ engine: plan.engine, model: plan.model, port: planned.port ?? null, replace: !!planned.replace || plan.engine === "mlxlm" }, reason)
        : null;
      if (refused) setRefusal(refused);
      else setError(reason);
    } finally { setBusy(false); }
  }

  const usePort = (port: number) => void planFor({ ...target, port });
  const replace = () => void planFor({ ...target, replace: true });
  const refusedPlan = refusalOf(plan?.decision);
  const said = outcome ? outcomeLine(outcome) : null;
  const alreadyLoaded = plan?.steps.length === 0 && !refusedPlan;
  const ready = !busy && !error && (!!outcome || alreadyLoaded);
  const url = outcome?.base_url ?? (plan?.decision?.action === "reuse" ? plan.decision.base_url : loadedUrl);
  const pick = url && plan ? modelIntent({ engine_url: url, model: outcome?.model ?? plan.model }) : undefined;
  useEffect(() => {
    if (ready && open) chatButton.current?.focus();
  }, [ready, open]);

  return (
    <>
      <Button size={size} variant={variant} icon="play" onClick={start} aria-label={t("Run {label}", { label })} title={t("Review how to load this model")}>{t("Run")}</Button>
      {open && (
        <Modal title={t("Run {label}", { label })} onClose={close} className="run-dialog" width={560}>
          <div className="stack">
            <div role="status">
              {plan === undefined && <p>{t("Checking installed engines for this model… This can take a few seconds. Nothing loads until you confirm.")}</p>}
              {plan && busy && (
                <p>{outcome ? t("Waiting for {engine} to answer…", { engine: ENGINE_NAMES[outcome.engine] }) : t("Loading the model into memory with {engine}…", { engine: ENGINE_NAMES[plan.engine] })}{" "}{t("Larger models can take longer. You can hide this window while loading continues.")}</p>
              )}
              {ready && <p>{pick ? t("Ready to chat.") : t("Model loaded. Choose the running engine and model in Chat.")}</p>}
            </div>
            {error && <Notice tone="error">{error}</Notice>}
            {plan === null && !error && (
              <Notice tone="warn">
                {t("No installed engine can run this model yet. Check Engines for llama.cpp or LM Studio for a GGUF file, Ollama for a tag or MLX-LM for an MLX folder on Apple Silicon.")}
              </Notice>
            )}
            {plan && !outcome && !busy && !error && (
              <>
                <div><strong>{ENGINE_NAMES[plan.engine]}</strong><p className="muted">{sentence(plan.reason)}</p></div>
                {plan.decision && <DecisionNote decision={plan.decision} model onUsePort={usePort} onReplace={replace} />}
                {plan.steps.length > 0 && !refusedPlan && (
                  <>
                    {showBasics && <p>{t("Run loads the model so you can chat with it. You can close it later from Engines.")}</p>}
                    {plan.steps.map((step, i) => /^POST\s/.test(step) ? (
                      <details key={i} open={!showBasics}>
                        <summary>{t("Technical details of the request")}</summary>
                        <div className="cmd">{step}</div>
                      </details>
                    ) : <div key={i} className="cmd">{step}</div>)}
                  </>
                )}
                {refusal && <RefusalNote refusal={refusal} onUsePort={usePort} onReplace={replace} />}
              </>
            )}
            {outcome && said && !error && (
              <Notice tone={busy ? "info" : said.tone}>
                {sentence(said.text)}
                {outcome.base_url && <details open={isExpert}><summary>{t("Engine address")}</summary><code>{outcome.base_url}</code></details>}
                {said.detail && <> <span className="small">{said.detail}</span></>}
              </Notice>
            )}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <Button variant={ready ? "ghost" : "secondary"} onClick={close}>{busy ? t("Hide") : ready || error ? t("Close") : t("Cancel")}</Button>
              {(plan === null || error || refusedPlan || refusal) && <Button icon="engine" onClick={() => leave("engines")}>{t("Open Engines")}</Button>}
              {(error || plan === null) && <Button icon="refresh" onClick={() => void planFor(planned)}>{t("Check again")}</Button>}
              {ready && (
                <>
                  {pick && <Button icon="benchmarks" onClick={() => leave("benchmarks", pick)}>{t("Quick benchmark")}</Button>}
                  <Button ref={chatButton} variant="primary" icon="chat" onClick={() => leave("chat", pick)}>{pick ? t("Chat with it") : t("Open Chat")}</Button>
                </>
              )}
              {plan && !outcome && !error && !refusal && plan.steps.length > 0 && !refusedPlan && (
                <Button variant="primary" icon="play" loading={busy} onClick={() => void run()}>{t("Run with {engine}", { engine: ENGINE_NAMES[plan.engine] })}</Button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
