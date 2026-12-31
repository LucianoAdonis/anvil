import { rich, t } from "../../lib/i18n";
import { useEffect, useId, useState } from "react";
import { api, ENGINE_NAMES, type EngineModel, type EngineStatus, type Suite } from "../../lib/api";
import { modelName } from "../../lib/format";
import { firstLocalChat } from "../../lib/recommend";
import { checkContext, loadContextFor, tokensText } from "../bench/context";
import { benchable } from "../bench/startLogic";
import { Button, Notice, Select } from "../ui";

/** Keep the guide's loopback check and the benchmark form's cloud-tag filter in sync. */
export function loadedModels(engines: EngineStatus[]) {
  return engines.flatMap((engine) => {
    if (!firstLocalChat([engine])) return [];
    return engine.models
      .filter((m) => m.loaded && benchable(m))
      .map((model) => ({ engine, model }));
  });
}

type Loaded = { engine: EngineStatus; model: EngineModel };

function label({ engine, model }: Loaded) {
  const port = new URL(engine.base_url).port;
  const name = ENGINE_NAMES[engine.kind];
  return `${port ? t("{engine} on port {port}", { engine: name, port }) : name} · ${modelName(model.id)}`;
}

/** Preview the bundled Quick suite. Benchmarks still reads the user's saved defaults. */
export function LoadedModel({ choices, selected, onChange, newcomer, onOpen }: {
  choices: Loaded[];
  selected: number;
  onChange: (index: number) => void;
  newcomer: boolean;
  onOpen: (page: "chat" | "benchmarks") => void;
}) {
  const [quick, setQuick] = useState<Suite>();
  useEffect(() => {
    api.suites().then((suites) => setQuick(suites.find((s) => s.id === "quick")))
      .catch(() => { /* The model is still usable without a context estimate. */ });
  }, []);

  const modelLabel = useId();
  const pick = choices[selected];
  const { engine, model } = pick;
  const check = quick && checkContext(quick, model, engine.kind);
  const details = [
    engine.version && `${ENGINE_NAMES[engine.kind]} ${engine.version}`,
    model.quantization,
    model.context_length ? t("{context_length} context loaded", { context_length: tokensText(model.context_length) }) : t("Context not reported"),
  ].filter(Boolean);

  return (
    <div className="recommend-card">
      {choices.length > 1 && (
        <Select autoFocus label={t("Loaded model")} value={selected} onChange={(e) => onChange(Number(e.target.value))}>
          {choices.map((choice, i) => <option key={i} value={i}>{label(choice)}</option>)}
        </Select>
      )}
      <strong id={modelLabel} className={choices.length > 1 ? "sr-only" : undefined} style={{ overflowWrap: "anywhere" }}>{label(pick)}</strong>
      <div className="stack" aria-live="polite">
        <p className="small muted num">
          {details.join(" · ")}
          {check && <>{" · "}{t("Quick needs at least {needed} tokens per request", { needed: tokensText(check.needed) })}</>}
        </p>
        {check && check.short.length > 0 && (
          <Notice tone="warn">{t("The loaded context is too short for Quick. Try reloading with {quick} context before testing.", { quick: tokensText(loadContextFor(quick)) })}</Notice>
        )}
      </div>
      <p>{rich("Choose {quick} to see how soon a reply starts (TTFT) and how fast it continues (decode tok/s). Confirm the engine, model and settings before selecting Run.", { quick: <strong>{t("Quick")}</strong> })}</p>
      {!newcomer && <p className="small muted">{t("After an engine update, repeat Quick with the same model file, context, thinking and parallel slots.")}</p>}
      <div className="row">
        <Button
          aria-describedby={modelLabel}
          autoFocus={choices.length === 1 && newcomer}
          variant={newcomer ? "primary" : "secondary"}
          icon="chat"
          onClick={() => onOpen("chat")}
        >{t("Chat with it")}</Button>
        <Button
          aria-describedby={modelLabel}
          autoFocus={choices.length === 1 && !newcomer}
          variant={newcomer ? "secondary" : "primary"}
          icon="benchmarks"
          onClick={() => onOpen("benchmarks")}
        >{t("Set up benchmark")}</Button>
      </div>
    </div>
  );
}
