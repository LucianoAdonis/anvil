// Chat presets ("setups"): the picker on a new chat, the Setup and Reading cards in the chat
// settings, and the dialog to save, edit, hide, delete and restore presets and to set the app
// defaults. Stored by anvil-core chat_presets.rs in chats/_presets.json.
import { useEffect, useRef, useState } from "react";
import { chatApi, type ChatDefaults, type ChatPreset, type ChatPresetSettings, type ChatPresetView, type ChatSettings, type Thinking } from "../../lib/api";
import { MAX_PACE, PACE_CHOICES, paceLabel } from "../../lib/chatPace";
import { matchesPreset, presetSummary, type ChatExtras } from "../../lib/chatPresets";
import { errorText } from "../../lib/format";
import { Button, Card, CardHeader, Icon, Modal, Notice, Toggle } from "../ui";

/** The preset a chat was set up from, when it still matches it. */
export function currentPreset(view: ChatPresetView | null, settings: ChatSettings): ChatPreset | null {
  const p = view?.presets.find((x) => x.id === settings.preset) ?? null;
  return p && matchesPreset(settings, p) ? p : null;
}

/** Presets as buttons, on a new chat. */
export function PresetPicker({ presets, current, onPick }: { presets: ChatPreset[]; current: string | null; onPick: (p: ChatPreset) => void }) {
  if (presets.length === 0) return null;
  return (
    <div className="preset-picker" role="group" aria-label="Chat setups">
      <p className="small muted">Start from a setup</p>
      <div className="preset-chips">
        {presets.map((p) => (
          <button key={p.id} type="button" className="preset-chip" aria-pressed={current === p.id} title={[p.description, presetSummary(p.settings)].filter(Boolean).join(" ")} onClick={() => onPick(p)}>
            {current === p.id && <Icon name="check" size={12} />}
            {p.name}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SetupCard({ view, settings, onApply, onSaveAs, onManage }: {
  view: ChatPresetView | null;
  settings: ChatSettings;
  onApply: (p: ChatPreset) => void;
  onSaveAs: () => void;
  onManage: () => void;
}) {
  const cur = currentPreset(view, settings);
  const changed = !cur && !!settings.preset && view?.presets.some((p) => p.id === settings.preset);
  return (
    <Card>
      <CardHeader title="Setup" />
      <div className="stack">
        <label>Preset
          <select
            aria-label="Chat preset"
            value={cur?.id ?? ""}
            disabled={!view}
            onChange={(e) => {
              const p = view?.presets.find((x) => x.id === e.target.value);
              if (p) onApply(p);
            }}
          >
            <option value="">{changed ? "Changed from a preset" : "Custom"}</option>
            {view?.presets.map((p) => <option key={p.id} value={p.id}>{p.name}{p.builtin ? "" : " (yours)"}</option>)}
          </select>
          <span className="field-hint">{cur ? cur.description || presetSummary(cur.settings) : "A preset sets the prompt, sampling, thinking, reading pace and suggested replies in one go."}</span>
        </label>
        <div className="row-actions">
          <Button size="sm" icon="plus" disabled={!view} onClick={onSaveAs}>Save as preset</Button>
          <Button size="sm" variant="ghost" icon="settings" disabled={!view} onClick={onManage}>Manage presets</Button>
        </div>
      </div>
    </Card>
  );
}

/** How long the app-default slider waits after the last move before it saves. */
export const PACE_SAVE_MS = 400;

/**
 * A pace that shows every move at once but reports it only on release or after `ms` without
 * moves, so dragging a slider stores one value instead of one per step.
 */
function useSettledPace(value: number | null, onChange: (v: number | null) => void, ms: number) {
  const [local, setLocalState] = useState<number | null>(value);
  const latest = useRef<number | null>(value);
  const setLocal = (v: number | null) => { latest.current = v; setLocalState(v); };
  const timer = useRef<number | null>(null);
  const pending = useRef(false);
  const cb = useRef(onChange);
  cb.current = onChange;
  // A new value from outside (saved, or another chat) replaces the local one unless a move waits.
  useEffect(() => { if (!pending.current) setLocal(value); }, [value]);
  const flush = (v: number | null) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    if (!pending.current) return;
    pending.current = false;
    cb.current(v);
  };
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
  return {
    local,
    move: (v: number) => {
      setLocal(v);
      pending.current = true;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => flush(v), ms);
    },
    release: () => flush(latest.current),
    set: (v: number | null) => {
      pending.current = true;
      setLocal(v);
      flush(v);
    },
  };
}

function PaceControl({ value, inherited, onChange, label = "Reading pace", settleMs = 0 }: { value: number | null; inherited?: string; onChange: (v: number | null) => void; label?: string; settleMs?: number }) {
  const settled = useSettledPace(value, onChange, settleMs);
  const shown = settleMs > 0 ? settled.local : value;
  const set = settleMs > 0 ? settled.set : onChange;
  const v = shown ?? 0;
  return (
    <div className="pace-control">
      <span className="pace-label">{label} <span className="num muted">{shown == null && inherited ? `default, ${inherited}` : v > 0 ? `${v} tok/s` : "off"}</span></span>
      <div className="pace-choices" role="group" aria-label={`${label} presets`}>
        {PACE_CHOICES.map((c) => (
          <button key={c.tps} type="button" className="preset-chip" aria-pressed={shown != null && v === c.tps} title={c.hint} onClick={() => set(c.tps)}>
            {c.label}{c.tps ? ` ~${c.tps}` : ""}
          </button>
        ))}
      </div>
      <input
        type="range"
        min={0}
        max={MAX_PACE}
        step={1}
        value={v}
        aria-label={`${label} in tokens per second`}
        onChange={(e) => (settleMs > 0 ? settled.move(Number(e.target.value)) : onChange(Number(e.target.value)))}
        onPointerUp={settleMs > 0 ? settled.release : undefined}
        onKeyUp={settleMs > 0 ? settled.release : undefined}
        onBlur={settleMs > 0 ? settled.release : undefined}
      />
      {shown != null && inherited !== undefined && <button type="button" className="link-button small" onClick={() => set(null)}>Use the default ({inherited})</button>}
    </div>
  );
}

export function ReadingCard({ settings, extras, defaults, onChange }: {
  settings: ChatSettings;
  extras: ChatExtras;
  defaults: ChatDefaults | null;
  onChange: (patch: Partial<ChatSettings>) => void;
}) {
  return (
    <Card>
      <CardHeader title="Reading and replies" />
      <div className="stack">
        <PaceControl value={settings.pace ?? null} inherited={paceLabel(defaults?.pace ?? 0)} onChange={(pace) => onChange({ pace })} />
        <span className="field-hint">Shows replies at this speed while the model writes at full speed. Show all, Stop or Esc shows the rest at once.</span>
        <Toggle label="Suggest replies" hint="After each reply, asks the model for 3 to 5 short replies you can pick (a second short request, thinking off)." checked={extras.suggestions} onChange={(e) => onChange({ suggestions: e.target.checked })} />
        {extras.suggestions && <Toggle label="Send on click" hint="Off: a suggestion goes in the message box to edit first." checked={extras.suggest_send} onChange={(e) => onChange({ suggest_send: e.target.checked })} />}
      </div>
    </Card>
  );
}

const THINKING: { value: string; label: string }[] = [
  { value: "", label: "Leave as is" },
  { value: "off", label: "off" },
  { value: "on", label: "on" },
  { value: "default", label: "engine default" },
];

function num(v: string): number | null {
  const n = Number(v);
  return v.trim() === "" || !Number.isFinite(n) ? null : n;
}

function triState(v: boolean | null | undefined): string {
  return v == null ? "" : v ? "on" : "off";
}

function fromTri(v: string): boolean | null {
  return v === "" ? null : v === "on";
}

function PresetForm({ draft, onDraft }: { draft: ChatPreset; onDraft: (p: ChatPreset) => void }) {
  const set = (patch: Partial<ChatPresetSettings>) => onDraft({ ...draft, settings: { ...draft.settings, ...patch } });
  const s = draft.settings;
  return (
    <div className="stack preset-form">
      <label>Name
        <input value={draft.name} maxLength={60} autoFocus onChange={(e) => onDraft({ ...draft, name: e.target.value })} placeholder="For example: Spanish tutor" />
      </label>
      <label>Description
        <input value={draft.description} maxLength={200} onChange={(e) => onDraft({ ...draft, description: e.target.value })} placeholder="One line on what it is for" />
      </label>
      <label>System prompt
        <textarea rows={4} value={s.system_prompt ?? ""} onChange={(e) => set({ system_prompt: e.target.value === "" ? null : e.target.value })} placeholder="Empty: the chat's folder prompt is used" />
      </label>
      <div className="form-row">
        <label>Temperature
          <input type="number" min={0} max={2} step={0.05} value={s.temperature ?? ""} placeholder="engine" onChange={(e) => set({ temperature: num(e.target.value) })} />
        </label>
        <label>Top P
          <input type="number" min={0} max={1} step={0.05} value={s.top_p ?? ""} placeholder="engine" onChange={(e) => set({ top_p: num(e.target.value) })} />
        </label>
        <label>Thinking
          <select value={s.thinking ?? ""} onChange={(e) => set({ thinking: (e.target.value || null) as Thinking | null })}>
            {THINKING.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
      </div>
      <div className="form-row">
        <label>Max tokens per reply
          <input type="number" min={16} step={256} value={s.max_tokens ?? ""} placeholder="4096" onChange={(e) => set({ max_tokens: num(e.target.value) })} />
        </label>
        <label>Context hint
          <input type="number" min={512} step={1024} value={s.context_hint ?? ""} placeholder="none" onChange={(e) => set({ context_hint: num(e.target.value) })} />
        </label>
      </div>
      <PaceControl value={s.pace ?? null} onChange={(pace) => set({ pace })} />
      <div className="form-row">
        <label>Suggested replies
          <select value={triState(s.suggestions)} onChange={(e) => set({ suggestions: fromTri(e.target.value) })}>
            <option value="">Leave as is</option><option value="on">on</option><option value="off">off</option>
          </select>
        </label>
        <label>Tools
          <select value={triState(s.tools)} onChange={(e) => set({ tools: fromTri(e.target.value) })}>
            <option value="">Leave as is</option><option value="on">on</option><option value="off">off</option>
          </select>
        </label>
      </div>
    </div>
  );
}

/** Manage presets and the app defaults; `initialDraft` opens straight on the editor. */
export function PresetsModal({ view, onView, onApply, initialDraft, onClose }: {
  view: ChatPresetView;
  onView: (v: ChatPresetView) => void;
  onApply: (p: ChatPreset) => void;
  initialDraft?: ChatPreset | null;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<ChatPreset | null>(initialDraft ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = (p: Promise<ChatPresetView>, after?: (v: ChatPresetView) => void) => {
    setBusy(true);
    setError(null);
    p.then((v) => { onView(v); after?.(v); })
      .catch((e) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  const saveDefaults = (patch: Partial<ChatDefaults>) => run(chatApi.defaultsSave({ ...view.defaults, ...patch }));

  if (draft) {
    const isNew = !draft.id;
    return (
      <Modal
        title={isNew ? "New preset" : `Edit ${draft.name || "preset"}`}
        onClose={() => (initialDraft ? onClose() : setDraft(null))}
        width={620}
        footer={
          <>
            <Button onClick={() => (initialDraft ? onClose() : setDraft(null))}>Cancel</Button>
            <Button
              variant="primary"
              icon="check"
              loading={busy}
              disabled={!draft.name.trim()}
              onClick={() => run(chatApi.presetSave(draft), (v) => {
                // A new preset is stored last among the user's.
                const saved = isNew ? v.presets.filter((p) => !p.builtin).pop() : v.presets.find((p) => p.id === draft.id);
                if (saved && initialDraft) onApply(saved);
                if (initialDraft) onClose(); else setDraft(null);
              })}
            >
              Save preset
            </Button>
          </>
        }
      >
        {error && <Notice tone="error">{error}</Notice>}
        <PresetForm draft={draft} onDraft={setDraft} />
      </Modal>
    );
  }

  return (
    <Modal title="Chat presets" onClose={onClose} width={640}>
      <div className="stack">
        {error && <Notice tone="error">{error}</Notice>}
        <ul className="preset-list" aria-label="Presets">
          {view.presets.map((p) => (
            <li key={p.id} className="preset-row">
              <div className="preset-row-text">
                <span className="preset-row-name"><strong>{p.name}</strong> <span className="chip subtle">{p.builtin ? "built-in" : "yours"}</span></span>
                <span className="small muted">{p.description || presetSummary(p.settings)}</span>
              </div>
              <div className="row-actions">
                <Button size="sm" onClick={() => { onApply(p); onClose(); }}>Use</Button>
                {p.builtin ? (
                  <Button size="sm" variant="ghost" icon="copy" aria-label={`Copy ${p.name}`} title="Make an editable copy" onClick={() => setDraft({ ...p, id: "", name: `${p.name} (copy)`, builtin: false })} />
                ) : (
                  <Button size="sm" variant="ghost" icon="pencil" aria-label={`Edit ${p.name}`} title="Edit" onClick={() => setDraft(p)} />
                )}
                <Button size="sm" variant="ghost" icon="trash" aria-label={`${p.builtin ? "Hide" : "Delete"} ${p.name}`} title={p.builtin ? "Hide (restore it any time)" : "Delete"} disabled={busy} onClick={() => run(chatApi.presetDelete(p.id))} />
              </div>
            </li>
          ))}
        </ul>
        <div className="row-actions">
          <Button size="sm" icon="plus" onClick={() => setDraft({ id: "", name: "", description: "", settings: {}, builtin: false, created_at: "", updated_at: "" })}>New preset</Button>
          {view.hidden.length > 0 && (
            <Button size="sm" variant="ghost" icon="refresh" disabled={busy} onClick={() => run(chatApi.presetsRestore())}>
              Restore {view.hidden.length} hidden built-in{view.hidden.length === 1 ? "" : "s"}
            </Button>
          )}
        </div>

        <h3 className="card-title-sm">App defaults</h3>
        <p className="small muted">Used by every chat and folder that does not set its own.</p>
        <PaceControl label="Default reading pace" value={view.defaults.pace ?? 0} settleMs={PACE_SAVE_MS} onChange={(pace) => saveDefaults({ pace })} />
        <Toggle label="Suggest replies in new chats" checked={view.defaults.suggestions} disabled={busy} onChange={(e) => saveDefaults({ suggestions: e.target.checked })} />
        <Toggle label="Clicking a suggestion sends it" hint="Off: it goes in the message box first." checked={view.defaults.suggest_send} disabled={busy} onChange={(e) => saveDefaults({ suggest_send: e.target.checked })} />
        <label>New chats start from
          <select value={view.defaults.new_chat_preset ?? ""} disabled={busy} onChange={(e) => saveDefaults({ new_chat_preset: e.target.value || null })}>
            <option value="">No preset</option>
            {view.presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </div>
    </Modal>
  );
}
