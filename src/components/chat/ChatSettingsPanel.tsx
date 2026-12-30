// Per-chat settings: engine and model, context budget with a token estimate, sampling,
// thinking and the system prompt. Empty fields inherit from the chat's folder.
import type { ReactNode } from "react";
import { ENGINE_NAMES, type ChatFolder, type ChatSettings, type EngineModel, type EngineStatus, type ModelCaps, type Thinking } from "../../lib/api";
import type { EffectiveSettings, RequestPlan } from "../../lib/chatPrompt";
import { DEFAULT_AVATAR, modelLabel } from "../../lib/chatView";
import { AvatarEditor } from "./Avatar";
import { Button, Card, CardHeader, Icon, Toggle } from "../ui";
import { rich, t } from "../../lib/i18n";

const HISTORY_CHOICES = [null, 2, 4, 8, 16, 32] as const;

function k(n: number): string {
  return n >= 1024 ? `${Math.round(n / 1024)}K` : String(n);
}

function numberOrNull(v: string): number | null {
  const n = Number(v);
  return v.trim() === "" || !Number.isFinite(n) ? null : n;
}

export function ModelOptions({ models, onDemand }: { models: EngineModel[]; onDemand: EngineModel[] }) {
  return (
    <>
      {models.map((m) => <option key={m.id} value={m.id} title={m.id}>{modelLabel(m.id)}</option>)}
      {onDemand.length > 0 && (
        <optgroup label={t("Loads on first message")}>
          {onDemand.map((m) => <option key={m.id} value={m.id} title={m.id}>{modelLabel(m.id)}</option>)}
        </optgroup>
      )}
    </>
  );
}

export function ChatSettingsPanel({ settings, folder, folders, folderId, effective, engine, model, loaded, caps, plan, memoriesActive, onChange, onFolder, onClose, tools, setup, reading }: {
  settings: ChatSettings;
  folder: ChatFolder | null;
  folders: ChatFolder[];
  folderId: string | null;
  effective: EffectiveSettings;
  engine: EngineStatus | null;
  model: string;
  loaded: EngineModel[];
  caps: ModelCaps | null;
  plan: RequestPlan;
  memoriesActive: number;
  onChange: (patch: Partial<ChatSettings>) => void;
  onFolder: (id: string | null) => void;
  onClose: () => void;
  /** The Tools card (src/components/tools/ChatToolsCard.tsx). */
  tools?: ReactNode;
  /** The Setup card (presets, src/components/chat/ChatPresets.tsx). */
  setup?: ReactNode;
  /** The Reading and replies card (pace and suggested replies). */
  reading?: ReactNode;
}) {
  const context = caps?.context_length ?? loaded.find((m) => m.id === model)?.context_length ?? null;
  const budget = context !== null ? context - effective.max_tokens : null;
  const used = plan.promptTokens;
  const fill = context ? Math.min(1, (used + effective.max_tokens) / context) : 0;
  const over = context !== null && plan.conversationTokens + effective.max_tokens > context;
  const folderPrompt = folder?.settings.system_prompt ?? "";

  return (
    <aside className="chat-side" aria-label={t("Chat settings")}>
      <div className="chat-side-head">
        <strong>{t("Chat settings")}</strong>
        <Button variant="ghost" size="sm" icon="x" aria-label={t("Hide chat settings")} onClick={onClose} />
      </div>
      {setup}
      <Card>
        <CardHeader title={t("Model")} />
        <dl className="dl compact">
          <dt>{t("Engine")}</dt>
          <dd>{engine ? ENGINE_NAMES[engine.kind] : t("none running")}</dd>
          <dt>{t("Model")}</dt>
          <dd className="truncate" title={model}>{modelLabel(model) || t("none loaded")}</dd>
          <dt>{t("Images")}</dt>
          <dd>{!model ? "n/a" : caps?.vision === true ? <><Icon name="check" size={12} />{" "}{t("reads images")}</> : caps?.vision === false ? t("text only") : t("unknown")}{caps?.source === "name" ? ` ${t("(from its name)")}` : ""}</dd>
          <dt>{t("Context")}</dt>
          <dd className="num">{context ? t("{context} tokens, as loaded", { context: k(context) }) : t("not reported")}</dd>
        </dl>
      </Card>

      {reading}

      {tools}

      <Card>
        <CardHeader title={t("Context")} />
        <div className="stack">
          <div className="ctx-meter" role="meter" aria-label={t("Context used by the next request")} aria-valuemin={0} aria-valuemax={context ?? 0} aria-valuenow={used + effective.max_tokens}>
            <div className={`ctx-fill${fill > 0.9 ? " hot" : ""}`} style={{ width: `${Math.round(fill * 100)}%` }} />
          </div>
          <p className="small muted num">
            {plan.dropped > 0 ? plan.dropped === 1 ? context ? t("About {used} tokens sent ({dropped} older message left out) + up to {max_tokens} for the reply of {context}.", { used: used.toLocaleString(), dropped: plan.dropped, max_tokens: effective.max_tokens.toLocaleString(), context: context.toLocaleString() }) : t("About {used} tokens sent ({dropped} older message left out) + up to {max_tokens} for the reply.", { used: used.toLocaleString(), dropped: plan.dropped, max_tokens: effective.max_tokens.toLocaleString() }) : context ? t("About {used} tokens sent ({dropped} older messages left out) + up to {max_tokens} for the reply of {context}.", { used: used.toLocaleString(), dropped: plan.dropped, max_tokens: effective.max_tokens.toLocaleString(), context: context.toLocaleString() }) : t("About {used} tokens sent ({dropped} older messages left out) + up to {max_tokens} for the reply.", { used: used.toLocaleString(), dropped: plan.dropped, max_tokens: effective.max_tokens.toLocaleString() }) : context ? t("About {used} tokens sent + up to {max_tokens} for the reply of {context}.", { used: used.toLocaleString(), max_tokens: effective.max_tokens.toLocaleString(), context: context.toLocaleString() }) : t("About {used} tokens sent + up to {max_tokens} for the reply.", { used: used.toLocaleString(), max_tokens: effective.max_tokens.toLocaleString() })}
          </p>
          {over && (
            <p className="small warn-text" role="status">
              <Icon name="alert" size={12} />{" "}
              {budget !== null && budget > 0 ? t("This conversation (about {conversationTokens} tokens) is longer than the context leaves for it ({budget}). The oldest messages are not sent.", { conversationTokens: plan.conversationTokens.toLocaleString(), budget: budget.toLocaleString() }) : t("This conversation (about {conversationTokens} tokens) is longer than the context. The oldest messages are not sent.", { conversationTokens: plan.conversationTokens.toLocaleString() })}
            </p>
          )}
          {settings.context_hint != null && (
            <p className="small muted num">
              {context !== null && context < settings.context_hint ? t("This setup is meant for about {context_hint} tokens of context; the model is loaded with {context}, so long chats lose their oldest messages sooner.", { context_hint: settings.context_hint.toLocaleString(), context: context.toLocaleString() }) : t("This setup is meant for about {context_hint} tokens of context.", { context_hint: settings.context_hint.toLocaleString() })}
            </p>
          )}
          {plan.overflow && <p className="small error-text" role="alert">{t("The newest message alone does not fit. Lower the max tokens, shorten the message or load the model with a longer context.")}</p>}
          <div className="form-row">
            <label>
              {t("Max tokens per reply")}
              <input type="number" min={16} step={256} value={settings.max_tokens ?? ""} placeholder={String(folder?.settings.max_tokens ?? 4096)} onChange={(e) => onChange({ max_tokens: numberOrNull(e.target.value) })} />
            </label>
            <label>
              {t("History sent")}
              <select value={settings.history ?? ""} onChange={(e) => onChange({ history: numberOrNull(e.target.value) })}>
                {HISTORY_CHOICES.map((h) => <option key={String(h)} value={h ?? ""}>{h === null ? t("All that fits") : t("Last {h} messages", { h })}</option>)}
              </select>
            </label>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title={t("Sampling")} />
        <div className="stack">
          <label>
            {t("Thinking")}
            <select value={settings.thinking ?? ""} onChange={(e) => onChange({ thinking: (e.target.value || null) as Thinking | null })}>
              <option value="">{folder?.settings.thinking ? t("{thinking} (folder)", { thinking: folder?.settings.thinking ?? t("off") }) : t("{thinking} (default)", { thinking: folder?.settings.thinking ?? t("off") })}</option>
              <option value="off">{t("off")}</option>
              <option value="on">{t("on")}</option>
              <option value="default">{t("engine default")}</option>
            </select>
            <span className="field-hint">{t("Off by default, so replies come straight away and speeds compare fairly with benchmarks.")}</span>
          </label>
          <label>
            {rich("Temperature {temperature}", { temperature: <span className="num muted">{effective.temperature ?? t("engine default")}</span> })}
            <input type="range" min={0} max={2} step={0.05} value={effective.temperature ?? 0.7} onChange={(e) => onChange({ temperature: Number(e.target.value) })} aria-label={t("Temperature")} />
          </label>
          {settings.temperature != null && <button type="button" className="link-button small" onClick={() => onChange({ temperature: null })}>{folder?.settings.temperature != null ? t("Use the folder's temperature") : t("Use the engine's temperature")}</button>}
          <label>
            {rich("Top P {top_p}", { top_p: <span className="num muted">{settings.top_p ?? folder?.settings.top_p ?? t("engine default")}</span> })}
            <input type="range" min={0} max={1} step={0.05} value={settings.top_p ?? folder?.settings.top_p ?? 1} onChange={(e) => onChange({ top_p: Number(e.target.value) })} aria-label={t("Top P")} />
          </label>
          {settings.top_p != null && <button type="button" className="link-button small" onClick={() => onChange({ top_p: null })}>{folder?.settings.top_p != null ? t("Use the folder's top P") : t("Use the engine's top P")}</button>}
        </div>
      </Card>

      <Card>
        <CardHeader title={t("Instructions")} />
        <div className="stack">
          <label>
            {t("Folder")}
            <select value={folderId ?? ""} onChange={(e) => onFolder(e.target.value || null)}>
              <option value="">{t("No folder")}</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
          <label>
            {t("System prompt")}
            <textarea value={settings.system_prompt ?? ""} onChange={(e) => onChange({ system_prompt: e.target.value === "" ? null : e.target.value })} rows={5} placeholder={folderPrompt ? t("From the folder: {folderPrompt}", { folderPrompt }) : t("For example: answer briefly and cite file names.")} />
            <span className="field-hint">{settings.system_prompt == null && folderPrompt ? t("Empty: the folder's prompt is used.") : t("Sent first with every message in this chat.")}</span>
          </label>
          <Toggle label={t("Include memories")} hint={memoriesActive === 1 ? t("{memoriesActive} memory applies to this chat", { memoriesActive }) : t("{memoriesActive} memories apply to this chat", { memoriesActive })} checked={effective.use_memories} onChange={(e) => onChange({ use_memories: e.target.checked })} />
        </div>
      </Card>

      <Card>
        <details className="side-details">
          <summary><Icon name="chevronRight" size={12} />{" "}{t("Appearance")}</summary>
          <p className="small muted">{t("Avatars for this chat only. \"App's\" uses the ones set under Folders and memories, Avatars.")}</p>
          <AvatarEditor
            label={t("Assistant in this chat")}
            role="assistant"
            inherit
            value={settings.avatars?.assistant ?? DEFAULT_AVATAR}
            onChange={(assistant) => onChange({ avatars: { user: settings.avatars?.user ?? DEFAULT_AVATAR, assistant } })}
          />
          <AvatarEditor
            label={t("You in this chat")}
            role="user"
            inherit
            value={settings.avatars?.user ?? DEFAULT_AVATAR}
            onChange={(user) => onChange({ avatars: { assistant: settings.avatars?.assistant ?? DEFAULT_AVATAR, user } })}
          />
        </details>
      </Card>
    </aside>
  );
}
