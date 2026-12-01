// Per-chat settings: engine and model, context budget with a token estimate, sampling,
// thinking and the system prompt. Empty fields inherit from the chat's folder.
import type { ReactNode } from "react";
import { ENGINE_NAMES, type ChatFolder, type ChatSettings, type EngineModel, type EngineStatus, type ModelCaps, type Thinking } from "../../lib/api";
import type { EffectiveSettings, RequestPlan } from "../../lib/chatPrompt";
import { DEFAULT_AVATAR, modelLabel } from "../../lib/chatView";
import { AvatarEditor } from "./Avatar";
import { Button, Card, CardHeader, Icon, Toggle } from "../ui";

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
        <optgroup label="Loads on first message">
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
    <aside className="chat-side" aria-label="Chat settings">
      <div className="chat-side-head">
        <strong>Chat settings</strong>
        <Button variant="ghost" size="sm" icon="x" aria-label="Hide chat settings" onClick={onClose} />
      </div>
      {setup}
      <Card>
        <CardHeader title="Model" />
        <dl className="dl compact">
          <dt>Engine</dt>
          <dd>{engine ? ENGINE_NAMES[engine.kind] : "none running"}</dd>
          <dt>Model</dt>
          <dd className="truncate" title={model}>{modelLabel(model) || "none loaded"}</dd>
          <dt>Images</dt>
          <dd>{!model ? "n/a" : caps?.vision === true ? <><Icon name="check" size={12} /> reads images</> : caps?.vision === false ? "text only" : "unknown"}{caps?.source === "name" ? " (from its name)" : ""}</dd>
          <dt>Context</dt>
          <dd className="num">{context ? `${k(context)} tokens, as loaded` : "not reported"}</dd>
        </dl>
      </Card>

      {reading}

      {tools}

      <Card>
        <CardHeader title="Context" />
        <div className="stack">
          <div className="ctx-meter" role="meter" aria-label="Context used by the next request" aria-valuemin={0} aria-valuemax={context ?? 0} aria-valuenow={used + effective.max_tokens}>
            <div className={`ctx-fill${fill > 0.9 ? " hot" : ""}`} style={{ width: `${Math.round(fill * 100)}%` }} />
          </div>
          <p className="small muted num">
            About {used.toLocaleString()} tokens sent{plan.dropped > 0 ? ` (${plan.dropped} older message${plan.dropped === 1 ? "" : "s"} left out)` : ""} + up to {effective.max_tokens.toLocaleString()} for the reply{context ? ` of ${context.toLocaleString()}` : ""}.
          </p>
          {over && (
            <p className="small warn-text" role="status">
              <Icon name="alert" size={12} /> This conversation (about {plan.conversationTokens.toLocaleString()} tokens) is longer than the context{budget !== null && budget > 0 ? ` leaves for it (${budget.toLocaleString()})` : ""}. The oldest messages are not sent.
            </p>
          )}
          {settings.context_hint != null && (
            <p className="small muted num">
              This setup is meant for about {settings.context_hint.toLocaleString()} tokens of context{context !== null && context < settings.context_hint ? `; the model is loaded with ${context.toLocaleString()}, so long chats lose their oldest messages sooner` : ""}.
            </p>
          )}
          {plan.overflow && <p className="small error-text" role="alert">The newest message alone does not fit. Lower the max tokens, shorten the message or load the model with a longer context.</p>}
          <div className="form-row">
            <label>Max tokens per reply
              <input type="number" min={16} step={256} value={settings.max_tokens ?? ""} placeholder={String(folder?.settings.max_tokens ?? 4096)} onChange={(e) => onChange({ max_tokens: numberOrNull(e.target.value) })} />
            </label>
            <label>History sent
              <select value={settings.history ?? ""} onChange={(e) => onChange({ history: numberOrNull(e.target.value) })}>
                {HISTORY_CHOICES.map((h) => <option key={String(h)} value={h ?? ""}>{h === null ? "All that fits" : `Last ${h} messages`}</option>)}
              </select>
            </label>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="Sampling" />
        <div className="stack">
          <label>Thinking
            <select value={settings.thinking ?? ""} onChange={(e) => onChange({ thinking: (e.target.value || null) as Thinking | null })}>
              <option value="">{`${folder?.settings.thinking ?? "off"} (${folder?.settings.thinking ? "folder" : "default"})`}</option>
              <option value="off">off</option>
              <option value="on">on</option>
              <option value="default">engine default</option>
            </select>
            <span className="field-hint">Off by default, so replies come straight away and speeds compare fairly with benchmarks.</span>
          </label>
          <label>Temperature <span className="num muted">{effective.temperature ?? "engine default"}</span>
            <input type="range" min={0} max={2} step={0.05} value={effective.temperature ?? 0.7} onChange={(e) => onChange({ temperature: Number(e.target.value) })} aria-label="Temperature" />
          </label>
          {settings.temperature != null && <button type="button" className="link-button small" onClick={() => onChange({ temperature: null })}>Use the {folder?.settings.temperature != null ? "folder's" : "engine's"} temperature</button>}
          <label>Top P <span className="num muted">{settings.top_p ?? folder?.settings.top_p ?? "engine default"}</span>
            <input type="range" min={0} max={1} step={0.05} value={settings.top_p ?? folder?.settings.top_p ?? 1} onChange={(e) => onChange({ top_p: Number(e.target.value) })} aria-label="Top P" />
          </label>
          {settings.top_p != null && <button type="button" className="link-button small" onClick={() => onChange({ top_p: null })}>Use the {folder?.settings.top_p != null ? "folder's" : "engine's"} top P</button>}
        </div>
      </Card>

      <Card>
        <CardHeader title="Instructions" />
        <div className="stack">
          <label>Folder
            <select value={folderId ?? ""} onChange={(e) => onFolder(e.target.value || null)}>
              <option value="">No folder</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
          <label>System prompt
            <textarea value={settings.system_prompt ?? ""} onChange={(e) => onChange({ system_prompt: e.target.value === "" ? null : e.target.value })} rows={5} placeholder={folderPrompt ? `From the folder: ${folderPrompt}` : "For example: answer briefly and cite file names."} />
            <span className="field-hint">{settings.system_prompt == null && folderPrompt ? "Empty: the folder's prompt is used." : "Sent first with every message in this chat."}</span>
          </label>
          <Toggle label="Include memories" hint={`${memoriesActive} memor${memoriesActive === 1 ? "y applies" : "ies apply"} to this chat`} checked={effective.use_memories} onChange={(e) => onChange({ use_memories: e.target.checked })} />
        </div>
      </Card>

      <Card>
        <details className="side-details">
          <summary><Icon name="chevronRight" size={12} /> Appearance</summary>
          <p className="small muted">Avatars for this chat only. "App's" uses the ones set under Folders and memories, Avatars.</p>
          <AvatarEditor
            label="Assistant in this chat"
            role="assistant"
            inherit
            value={settings.avatars?.assistant ?? DEFAULT_AVATAR}
            onChange={(assistant) => onChange({ avatars: { user: settings.avatars?.user ?? DEFAULT_AVATAR, assistant } })}
          />
          <AvatarEditor
            label="You in this chat"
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
