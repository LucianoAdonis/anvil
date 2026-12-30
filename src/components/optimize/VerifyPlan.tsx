import { useLayoutEffect, useRef, useState } from "react";
import { api, benchApi, GOAL_LABELS, type EngineStatus, type OptimizeRequest, type Recommendation } from "../../lib/api";
import { benchable } from "../bench/startLogic";
import { Button, Notice, useToast } from "../ui";
import { t } from "../../lib/i18n";

interface Props {
  rec: Recommendation;
  request: OptimizeRequest;
  running: EngineStatus | null;
  profileName: string;
  refresh: (detected: EngineStatus[]) => void;
}

function target(engine: EngineStatus | null, id: string) {
  const matches = engine?.models.filter((m) => m.id === id) ?? [];
  if (!engine) return { problem: t("The selected engine is unavailable.") };
  if (matches.length !== 1) return { problem: t("Choose a model listed once by this engine.") };
  const model = matches[0];
  if (model.embedding) return { problem: t("Choose a chat model for this benchmark.") };
  if (!benchable(model)) return { problem: t("This model runs on a hosted service. Choose a local model.") };
  if (!model.loaded) return { problem: t("The model is not loaded. Load the intended profile first.") };
  return { model };
}

/** Recheck the target on the same endpoint immediately before the explicit
 * benchmark action. Never substitute another model, server or suggested setup. */
export function VerifyPlan({ rec, request, running, profileName, refresh }: Props) {
  const notify = useToast();
  const [busy, setBusy] = useState<"check" | "verify" | null>(null);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const sequence = useRef({ id: 0 }).current;
  const check = target(running, request.model);
  // Reset before the new button can be clicked. A passive effect can otherwise
  // clear the pending state of a verification that has already started.
  useLayoutEffect(() => {
    setBusy(null);
    setError("");
    setChanged(false);
    return () => { ++sequence.id; };
  }, [request, profileName, sequence]);

  async function run(start: boolean) {
    if (busy || (start && (changed || !check.model || !running))) return;
    const token = ++sequence.id;
    const current = () => token === sequence.id;
    setBusy(start ? "verify" : "check");
    setError("");
    let submitted = false;
    try {
      const detected = await api.enginesDetect();
      if (!current()) return;
      if (!start) {
        refresh(detected);
        return;
      }
      const engines = detected.filter((e) => e.running && e.kind === request.engine && e.base_url === running?.base_url);
      const server = engines.length === 1 ? engines[0] : null;
      const latest = target(server, request.model);
      if (!server || !latest.model || latest.model.quantization !== check.model?.quantization ||
        latest.model.context_length !== check.model?.context_length || server.version !== running?.version) {
        setChanged(true);
        setError(t("The verification target changed. Refresh loaded models and review the recommendation again."));
        return;
      }
      submitted = true;
      await benchApi.runTyped({
        run_type: "multi-agent", base_url: server.base_url, model: request.model, api_key: null,
        engine: server.kind, engine_version: server.version, profile: { ...rec.profile, name: profileName.trim() || rec.profile.name },
        thinking: rec.profile.thinking, suite: null, levels: rec.verify_levels, agent_turns: null,
        label: rec.slots === 1 ? t("Optimize: {goal_labels}, {slots} slot", { goal_labels: t(GOAL_LABELS[rec.goal]), slots: rec.slots }) : t("Optimize: {goal_labels}, {slots} slots", { goal_labels: t(GOAL_LABELS[rec.goal]), slots: rec.slots }), gpu_sampling: true,
      });
      notify({ title: t("Multi-agent run started"), text: t("Levels {verify_levels}. Follow it on the Benchmarks page.", { verify_levels: rec.verify_levels.join(", ") }), tone: "info" });
    } catch {
      const message = submitted ? t("Could not start verification. Check the running model and try again.") :
        t("Could not refresh loaded models. No benchmark started.");
      if (current()) setError(message);
      else if (submitted) notify({ title: t("Verification failed"), text: message, tone: "bad" });
    } finally { if (current()) setBusy(null); }
  }

  return <div className="stack" style={{ marginTop: 12 }}>
    <h3>{t("Verify this setup")}</h3>
    <div className="small muted">
      {t("Recommended {slots} parallel slots", { slots: rec.slots })}
      {" · "}
      {t("thinking requested {thinking}", { thinking: t(rec.profile.thinking) })}
      {" · "}
      {t("agent levels {verify_levels}. Actual slots and observed thinking depend on the running engine.", { verify_levels: rec.verify_levels.join(", ") })}
    </div>
    {check.problem ? <Notice>{check.problem}</Notice> : !changed && check.model && <p className="small">
      {t("Detected loaded")}
      {" · "}
      {request.model}
      {" · "}
      {t("quant {quantization}", { quantization: check.model.quantization ?? t("unknown") })}
      {" · "}
      {t("engine context {context_length}. Confirm you loaded this profile before testing. A matching model name alone cannot verify its settings.", { context_length: check.model.context_length || t("unknown") })}
    </p>}
    <div className="row">
      <Button size="sm" icon="refresh" disabled={!!busy} loading={busy === "check"} onClick={() => void run(false)}>{t("Refresh loaded models")}</Button>
      <Button icon="benchmarks" disabled={!!busy || !!check.problem || changed}
        loading={busy === "verify"} onClick={() => void run(true)}>{t("Verify with the multi-agent benchmark")}</Button>
    </div>
    {error && <Notice tone="error">{error}</Notice>}
  </div>;
}
