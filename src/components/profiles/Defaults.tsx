import { fromData, FromData } from "../../lib/fromData";
import { errorText, num } from "../../lib/format";
import { useMemo, useState } from "react";
import {
  ENGINE_NAMES,
  runnableFile,
  MODEL_PLACEHOLDER,
  autoValue,
  type AutoNumber,
  type DefaultFamily,
  type DefaultProfile,
  type DefaultStatus,
  type EngineKind,
  type EngineStatus,
  type LibraryFile,
  type Profile,
} from "../../lib/api";
import EngineIcon from "../EngineIcon";
import { engineMeta } from "../engineMeta";
import { Badge, Button, Card, Chip, Icon, Notice } from "../ui";
import { EvidenceBadge } from "../../pages/Optimize";
import { EffectPanel } from "./EffectPanel";
import { StartedNote } from "../engines/StartDecisionNote";
import { rich, t } from "../../lib/i18n";

export function shortContext(value: AutoNumber | null | undefined): string {
  const n = autoValue(value);
  if (n == null) return t("Auto");
  return n >= 1024 && n % 1024 === 0 ? `${n / 1024}K` : num(n);
}

/** "Coding agent (LM Studio)": the family in the app's language, the engine's name as it is. */
const defaultTitle = (title: string) => title.replace(/^(.*?)( \([^)]*\))?$/, (_, family: string, engine = "") => fromData(family) + engine);

/** Model ids to offer for an engine: what its running server lists, then library files. */
export function modelChoices(engine: EngineKind, engines: EngineStatus[], library: LibraryFile[]): string[] {
  const running = engines.filter((e) => e.running && e.kind === engine).flatMap((e) => e.models.filter((m) => !m.embedding).map((m) => m.id));
  const files = library.filter(runnableFile).map((f) => (engine === "llamacpp" ? f.path : f.file_name.replace(/\.gguf$/i, "")));
  return [...new Set([...running, ...files])];
}

/** The model a template starts with: the engine's loaded model, else nothing. */
export function suggestedModel(engine: EngineKind, engines: EngineStatus[]): string {
  const e = engines.find((x) => x.running && x.kind === engine);
  const m = e?.models.find((x) => x.loaded && !x.embedding) ?? e?.models.find((x) => !x.embedding);
  return m?.id ?? "";
}

/** The left-hand list: one compact block per family, one button per engine template. */
export function DefaultsList({ families, defaults, status, engine, selected, onSelect }: {
  families: DefaultFamily[];
  defaults: DefaultProfile[];
  status: DefaultStatus[];
  engine: EngineKind | "all";
  selected: string | null;
  onSelect: (d: DefaultProfile) => void;
}) {
  const hidden = new Set(status.filter((s) => s.hidden).map((s) => s.id));
  const byId = new Map(status.map((s) => [s.id, s]));
  return (
    <div className="defaults-list">
      {families.map((f) => {
        const items = defaults.filter((d) => d.family === f.id && !hidden.has(d.id) && (engine === "all" || d.engine === engine));
        if (items.length === 0) return null;
        return (
          <div className="default-family" key={f.id} role="group" aria-label={fromData(f.title)}>
            <div className="default-family-head">
              <strong>{fromData(f.title)}</strong>
              <span className="small muted"><FromData text={f.summary} /></span>
            </div>
            <div className="default-engines">
              {items.map((d) => {
                const meta = engineMeta(d.engine);
                const st = byId.get(d.id);
                return (
                  <button
                    key={d.id}
                    type="button"
                    className="default-pill"
                    aria-pressed={selected === d.id}
                    aria-label={defaultTitle(d.title)}
                    title={t("{title}: {context} x {parallel}, thinking {thinking}", { title: defaultTitle(d.title), context: shortContext(d.profile.context), parallel: d.profile.parallel, thinking: t(d.profile.thinking) })}
                    onClick={() => onSelect(d)}
                  >
                    <EngineIcon {...meta} size={20} name={ENGINE_NAMES[d.engine]} />
                    <span>{ENGINE_NAMES[d.engine]}</span>
                    <span className="num subtle">{((autoValue(d.profile.parallel) ?? 1) > 1) ? `${shortContext(d.profile.context)} x${d.profile.parallel}` : shortContext(d.profile.context)}</span>
                    {st?.copy && <span className={`default-dot${st.changed ? " changed" : ""}`} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export type ApplyResult =
  | { profile: Profile; started: { base_url: string; command: string[]; reused?: boolean; note?: string | null } | null; error?: string }
  | { error: string; profile?: undefined };

/** A selected template: what it is, what it changes, and the ways to use it. */
export function DefaultDetail({ d, family, status, engines, library, modelPathFor, busy, result, onApply, onDuplicate, onHide, onOptimize, onOpenProfile, onIntegrations }: {
  d: DefaultProfile;
  family: DefaultFamily | undefined;
  status: DefaultStatus | undefined;
  engines: EngineStatus[];
  library: LibraryFile[];
  modelPathFor: (engine: EngineKind, model: string) => string | null;
  busy: boolean;
  result: ApplyResult | null;
  onApply: (model: string, start: boolean) => void;
  onDuplicate: (model: string) => void;
  onHide: () => void;
  onOptimize: (model: string) => void;
  onOpenProfile: (name: string) => void;
  onIntegrations: () => void;
}) {
  const [model, setModel] = useState(() => suggestedModel(d.engine, engines));
  const choices = useMemo(() => modelChoices(d.engine, engines, library), [d.engine, engines, library]);
  const meta = engineMeta(d.engine);
  const m = model.trim();
  const preview: Profile = { ...d.profile, model: m || MODEL_PLACEHOLDER };
  const listId = `models-${d.id}`;
  const p = d.profile;

  return (
    <Card aria-label={t("Built-in default {title}", { title: defaultTitle(d.title) })}>
      <div className="card-head">
        <EngineIcon {...meta} size={32} name={ENGINE_NAMES[d.engine]} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2>{defaultTitle(d.title)}</h2>
          <div className="small muted">{family && <FromData text={family.summary} />}</div>
        </div>
        <Badge tone="accent">{t("Built-in")}</Badge>
      </div>

      <div className="chips" style={{ marginTop: 12 }}>
        <Chip>{autoValue(p.context) == null ? t("Auto context") : t("{context} per slot", { context: shortContext(p.context) })}</Chip>
        <Chip>{autoValue(p.parallel) == null ? t("Auto slots") : p.parallel === 1 ? t("{parallel} slot", { parallel: p.parallel }) : t("{parallel} slots", { parallel: p.parallel })}</Chip>
        <Chip>{t("thinking {thinking}", { thinking: t(p.thinking) })}</Chip>
        {p.kv_cache && <Chip>KV {p.kv_cache}</Chip>}
        {p.flash_attention != null && <Chip>{p.flash_attention ? t("flash attention on") : t("flash attention off")}</Chip>}
        {p.temperature != null && <Chip>{t("temp {temperature}", { temperature: p.temperature })}</Chip>}
        {p.port != null && <Chip>:{p.port}</Chip>}
        {Object.entries(p.env ?? {}).map(([k, v]) => <Chip key={k}>{k}={v}</Chip>)}
        <EvidenceBadge evidence={d.evidence} />
      </div>

      {status?.copy && (
        <div style={{ marginTop: 12 }}>
          <Notice tone={status.changed ? "warn" : "info"}>
            {status.changed ? rich("Your profile {copy} was made from this default and has been changed since; Restore defaults resets it (its model stays).", { copy: <strong>{status.copy}</strong> }) : rich("Your profile {copy} was made from this default.", { copy: <strong>{status.copy}</strong> })}{" "}
            <button type="button" className="link-button" onClick={() => onOpenProfile(status.copy!)}>{t("Open it")}</button>
          </Notice>
        </div>
      )}

      <details className="small" style={{ marginTop: 12 }}>
        <summary className="details-summary">{t("Why these values")}</summary>
        <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
          {d.why.map((w) => <li key={w}><FromData text={w} /></li>)}
        </ul>
      </details>

      <div className="card-section" style={{ marginTop: 16 }}>
        <label>
          <span>{t("Model for {engine_names}", { engine_names: ENGINE_NAMES[d.engine] })}</span>
          <input
            type="text"
            list={listId}
            value={model}
            placeholder={d.engine === "llamacpp" ? t("GGUF path or library file") : t("model id")}
            onChange={(e) => setModel(e.target.value)}
          />
          <datalist id={listId}>
            {choices.map((c) => <option key={c} value={c} />)}
          </datalist>
          <span className="field-hint">{t("The template keeps every setting; only the model is yours to pick.")}</span>
        </label>
      </div>

      <div style={{ marginTop: 16 }}>
        <EffectPanel profile={preview} modelPath={m ? modelPathFor(d.engine, m) : null} />
      </div>

      {result && (
        <div style={{ marginTop: 16 }} aria-live="polite">
          {result.profile ? (
            <Notice tone={result.error ? "warn" : "success"}>
              <div className="stack" style={{ gap: 6 }}>
                <span>
                  {rich("Saved profile {name}.", { name: <strong>{result.profile.name}</strong> })}{" "}
                  {result.started
                    ? <>{rich("Loaded {model} into {engine_names} at {base_url}.", { model: <strong>{result.profile.model}</strong>, engine_names: ENGINE_NAMES[result.profile.engine], base_url: <code className="mono">{result.started.base_url}</code> })}</>
                    : result.error
                      ? <>{t("Starting failed: {error}", { error: result.error })}</>
                      : <>{t("Not started yet.")}</>}
                </span>
                <StartedNote started={result.started} inline />
                {result.started && result.started.command.length > 0 && <code className="mono small">{result.started.command.join(" ")}</code>}
                <div className="row" style={{ gap: 8 }}>
                  <Button size="sm" icon="profiles" onClick={() => onOpenProfile(result.profile!.name)}>{t("Open profile")}</Button>
                  {result.started && <Button size="sm" icon="link" onClick={onIntegrations}>{t("Connect a tool")}</Button>}
                </div>
              </div>
            </Notice>
          ) : (
            <Notice tone="error">{errorText(result.error)}</Notice>
          )}
        </div>
      )}

      <div className="card-foot wrap" style={{ marginTop: 20 }}>
        <Button variant="primary" icon="play" disabled={!m} loading={busy} onClick={() => onApply(m, true)}>{t("Apply and start")}</Button>
        <Button icon="plus" disabled={!m || busy} onClick={() => onApply(m, false)}>{t("Save as profile")}</Button>
        <Button icon="copy" onClick={() => onDuplicate(m)}>{t("Duplicate to edit")}</Button>
        <Button icon="zap" variant="ghost" onClick={() => onOptimize(m)}>{t("Open in Optimize")}</Button>
        <span className="spacer" />
        <Button icon="x" variant="ghost" onClick={onHide} title={t("Hide this default; Restore defaults brings it back")}>{t("Hide")}</Button>
      </div>
      {!m && <p className="small muted" style={{ marginTop: 8 }}><Icon name="info" size={12} />{" "}{t("Pick a model to apply it.")}</p>}
    </Card>
  );
}
