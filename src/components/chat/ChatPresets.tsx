// Chat presets ("setups"): the picker on a new chat, the Setup and Reading cards in the chat
// settings, and the dialog to save, edit, hide, delete and restore presets and to set the app
// defaults. Stored by anvil-core chat_presets.rs in chats/_presets.json.
import { getLang, msg, rich, t } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { chatApi, type ChatDefaults, type ChatPreset, type ChatPresetSettings, type ChatPresetView, type ChatSettings, type Delivery, type SuggestOptions, type Thinking } from "../../lib/api";
import { MAX_PACE, PACE_CHOICES, paceLabel } from "../../lib/chatPace";
import { MAX_SUGGEST, MIN_SUGGEST, matchesPreset, normalSuggestOptions, presetSummary, SUGGEST_DEFAULTS, SUGGEST_LENGTHS, SUGGEST_STYLES, type ChatExtras } from "../../lib/chatPresets";
import { deliveryLabel, MAX_DELAY_SECONDS, MAX_TYPING_CPS, normalDelivery, TYPING_CHOICES, WHOLE_DEFAULTS } from "../../lib/chatDelivery";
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
    <div className="preset-picker" role="group" aria-label={t("Chat setups")}>
      <p className="small muted">{t("Start from a setup")}</p>
      <div className="preset-chips">
        {presets.map((p) => (
          <button key={p.id} type="button" className="preset-chip" aria-pressed={current === p.id} title={[p.builtin ? t(p.description) : p.description, getLang() === "en" ? presetSummary(p.settings) : ""].filter(Boolean).join(" ")} onClick={() => onPick(p)}>
            {current === p.id && <Icon name="check" size={12} />}
            {p.builtin ? t(p.name) : p.name}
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
      <CardHeader title={t("Setup")} />
      <div className="stack">
        <label>
          {t("Preset")}
          <select
            aria-label={t("Chat preset")}
            value={cur?.id ?? ""}
            disabled={!view}
            onChange={(e) => {
              const p = view?.presets.find((x) => x.id === e.target.value);
              if (p) onApply(p);
            }}
          >
            <option value="">{changed ? t("Changed from a preset") : t("Custom")}</option>
            {view?.presets.map((p) => <option key={p.id} value={p.id}>{p.builtin ? p.name : t("{name} (yours)", { name: p.name })}</option>)}
          </select>
          <span className="field-hint">{cur ? cur.description || presetSummary(cur.settings) : t("A preset sets the prompt, sampling, thinking, reading pace and suggested replies in one go.")}</span>
        </label>
        <div className="row-actions">
          <Button size="sm" icon="plus" disabled={!view} onClick={onSaveAs}>{t("Save as preset")}</Button>
          <Button size="sm" variant="ghost" icon="settings" disabled={!view} onClick={onManage}>{t("Manage presets")}</Button>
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

function PaceControl({ value, inherited, onChange, label = t("Reading pace"), settleMs = 0 }: { value: number | null; inherited?: string; onChange: (v: number | null) => void; label?: string; settleMs?: number }) {
  const settled = useSettledPace(value, onChange, settleMs);
  const shown = settleMs > 0 ? settled.local : value;
  const set = settleMs > 0 ? settled.set : onChange;
  const v = shown ?? 0;
  return (
    <div className="pace-control">
      <span className="pace-label">{label} <span className="num muted">{shown == null && inherited ? t("default, {inherited}", { inherited }) : v > 0 ? `${v} tok/s` : t("off")}</span></span>
      <div className="pace-choices" role="group" aria-label={t("{label} presets", { label })}>
        {PACE_CHOICES.map((c) => (
          <button key={c.tps} type="button" className="preset-chip" aria-pressed={shown != null && v === c.tps} title={t(c.hint)} onClick={() => set(c.tps)}>
            {c.tps ? `${t(c.label)} ~${c.tps}` : t(c.label)}
          </button>
        ))}
      </div>
      <input
        type="range"
        min={0}
        max={MAX_PACE}
        step={1}
        value={v}
        aria-label={t("{label} in tokens per second", { label })}
        onChange={(e) => (settleMs > 0 ? settled.move(Number(e.target.value)) : onChange(Number(e.target.value)))}
        onPointerUp={settleMs > 0 ? settled.release : undefined}
        onKeyUp={settleMs > 0 ? settled.release : undefined}
        onBlur={settleMs > 0 ? settled.release : undefined}
      />
      {shown != null && inherited !== undefined && <button type="button" className="link-button small" onClick={() => set(null)}>{t("Use the default ({inherited})", { inherited })}</button>}
    </div>
  );
}

/** A number box that reports a value on blur or Enter, so typing "12" stores one value. */
function NumField({ label, value, min, max, step, onCommit, unit }: { label: string; value: number; min: number; max: number; step: number; unit?: string; onCommit: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (text.trim() === "" || !Number.isFinite(n)) { setText(String(value)); return; }
    const v = Math.min(max, Math.max(min, n));
    setText(String(v));
    if (v !== value) onCommit(v);
  };
  return (
    <label>{label}{unit ? <span className="subtle"> ({unit})</span> : null}
      <input type="number" min={min} max={max} step={step} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
    </label>
  );
}

/**
 * Delivery: streamed (at the reading pace) or the whole reply after a delay. `value` is what
 * this level sets; `inherited` (when given) offers "Default" and names what it would be.
 */
export function DeliveryControl({ value, inherited, onChange, label = t("Delivery") }: { value: Delivery | null; inherited?: string; onChange: (d: Delivery | null) => void; label?: string }) {
  const whole = normalDelivery(value);
  const mode = value == null ? "" : whole ? "whole" : "stream";
  const set = (patch: Partial<Delivery>) => onChange({ ...(whole ?? WHOLE_DEFAULTS), ...patch, mode: "whole" });
  return (
    <div className="stack delivery-control" style={{ gap: 8 }}>
      <label>{label}
        <select aria-label={label} value={mode} onChange={(e) => {
          const m = e.target.value;
          if (m === "") onChange(null);
          else if (m === "stream") onChange({ ...(whole ?? WHOLE_DEFAULTS), mode: "stream" });
          else onChange({ ...(whole ?? WHOLE_DEFAULTS), mode: "whole" });
        }}>
          {inherited !== undefined && <option value="">{t("Default ({inherited})", { inherited })}</option>}
          <option value="stream">{t("Stream as it is written")}</option>
          <option value="whole">{t("Whole message after a delay")}</option>
        </select>
        <span className="field-hint">{whole ? t("Shows a typing indicator while the model writes, then the complete reply. The reply is saved as it streams; Stop or Show all shows it at once.") : t("Shows the reply as the model writes it, at the reading pace below when one is set.")}</span>
      </label>
      {whole && (
        <>
          <div className="pace-choices" role="group" aria-label={t("Delay")}>
            <button type="button" className="preset-chip" aria-pressed={whole.delay === "typing"} onClick={() => set({ delay: "typing" })}>{t("Typing speed")}</button>
            <button type="button" className="preset-chip" aria-pressed={whole.delay === "fixed"} onClick={() => set({ delay: "fixed" })}>{t("Fixed delay")}</button>
          </div>
          {whole.delay === "fixed" ? (
            <div className="delivery-fields">
              <NumField label={t("Wait")} unit={t("seconds")} value={whole.seconds} min={0} max={MAX_DELAY_SECONDS} step={0.5} onCommit={(seconds) => set({ seconds })} />
            </div>
          ) : (
            <>
              <div className="pace-choices" role="group" aria-label={t("Typing speed presets")}>
                {TYPING_CHOICES.map((c) => (
                  <button key={c.cps} type="button" className="preset-chip" aria-pressed={whole.chars_per_second === c.cps} onClick={() => set({ chars_per_second: c.cps })}>{t(c.label)} ~{c.cps}</button>
                ))}
              </div>
              <div className="delivery-fields">
                <NumField label={t("Typing speed")} unit={t("chars/s")} value={whole.chars_per_second} min={1} max={MAX_TYPING_CPS} step={1} onCommit={(chars_per_second) => set({ chars_per_second })} />
                <NumField label={t("At least")} unit="s" value={whole.min_seconds} min={0} max={MAX_DELAY_SECONDS} step={0.5} onCommit={(min_seconds) => set({ min_seconds, max_seconds: Math.max(min_seconds, whole.max_seconds) })} />
                <NumField label={t("At most")} unit="s" value={whole.max_seconds} min={0} max={MAX_DELAY_SECONDS} step={0.5} onCommit={(max_seconds) => set({ max_seconds, min_seconds: Math.min(max_seconds, whole.min_seconds) })} />
              </div>
            </>
          )}
          <Toggle label={t("Split long replies by paragraph")} hint={t("Each paragraph arrives as its own bubble after its own delay, like a messaging app.")} checked={whole.split} onChange={(e) => set({ split: e.target.checked })} />
        </>
      )}
    </div>
  );
}

/** How many suggested replies, how long, in what style, and the user's own instruction. */
export function SuggestOptionsControl({ value, onChange }: { value: SuggestOptions; onChange: (o: SuggestOptions) => void }) {
  const o = normalSuggestOptions(value);
  const set = (patch: Partial<SuggestOptions>) => onChange({ ...o, ...patch });
  const [own, setOwn] = useState(o.instruction);
  useEffect(() => setOwn(o.instruction), [o.instruction]);
  return (
    <div className="stack suggest-options" style={{ gap: 8 }}>
      <div className="delivery-fields">
        <label>
          {t("How many")}
          <select aria-label={t("How many suggested replies")} value={o.count} onChange={(e) => set({ count: Number(e.target.value) })}>
            {Array.from({ length: MAX_SUGGEST - MIN_SUGGEST + 1 }, (_, i) => MIN_SUGGEST + i).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label>
          {t("Length")}
          <select aria-label={t("Suggestion length")} value={o.length} onChange={(e) => set({ length: e.target.value as SuggestOptions["length"] })}>
            {SUGGEST_LENGTHS.map((l) => <option key={l.value} value={l.value}>{t(l.label)}</option>)}
          </select>
        </label>
        <label>
          {t("Style")}
          <select aria-label={t("Suggestion style")} value={o.style} onChange={(e) => set({ style: e.target.value as SuggestOptions["style"] })}>
            {SUGGEST_STYLES.map((l) => <option key={l.value} value={l.value}>{t(l.label)}</option>)}
          </select>
        </label>
      </div>
      <span className="field-hint">{t(SUGGEST_STYLES.find((x) => x.value === o.style)?.hint ?? "")}</span>
      <label>
        {rich("How to write them {optional}", { optional: <span className="subtle">{t("(optional)")}</span> })}
        <textarea rows={2} maxLength={500} value={own} placeholder={t("For example: answer as my character, Mara; include one bold choice")} onChange={(e) => setOwn(e.target.value)} onBlur={() => { if (own !== o.instruction) set({ instruction: own }); }} />
      </label>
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
      <CardHeader title={t("Reading and replies")} />
      <div className="stack">
        <DeliveryControl value={settings.delivery ?? null} inherited={deliveryLabel(normalDelivery(defaults?.delivery))} onChange={(delivery) => onChange({ delivery })} />
        {!extras.delivery && (
          <>
            <PaceControl value={settings.pace ?? null} inherited={paceLabel(defaults?.pace ?? 0)} onChange={(pace) => onChange({ pace })} />
            <span className="field-hint">{t("Shows replies at this speed while the model writes at full speed. Show all, Stop or Esc shows the rest at once.")}</span>
          </>
        )}
        <Toggle label={t("Suggest replies")} hint={t("After each reply, asks the model for {count} replies you can pick (a second short request, thinking off). More asks for others.", { count: extras.suggest_options.count })} checked={extras.suggestions} onChange={(e) => onChange({ suggestions: e.target.checked })} />
        {extras.suggestions && (
          <>
            <SuggestOptionsControl value={extras.suggest_options} onChange={(suggest_options) => onChange({ suggest_options })} />
            <Toggle label={t("Send on click")} hint={t("Off: a suggestion goes in the message box to edit first. On: it is sent, and the pencil on it puts it in the box instead.")} checked={extras.suggest_send} onChange={(e) => onChange({ suggest_send: e.target.checked })} />
          </>
        )}
      </div>
    </Card>
  );
}

const THINKING: { value: string; label: string }[] = [
  { value: "", label: msg("Leave as is") },
  { value: "off", label: msg("off") },
  { value: "on", label: msg("on") },
  { value: "default", label: msg("engine default") },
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
      <label>
        {t("Name")}
        <input value={draft.name} maxLength={60} autoFocus onChange={(e) => onDraft({ ...draft, name: e.target.value })} placeholder={t("For example: Spanish tutor")} />
      </label>
      <label>
        {t("Description")}
        <input value={draft.description} maxLength={200} onChange={(e) => onDraft({ ...draft, description: e.target.value })} placeholder={t("One line on what it is for")} />
      </label>
      <label>
        {t("System prompt")}
        <textarea rows={4} value={s.system_prompt ?? ""} onChange={(e) => set({ system_prompt: e.target.value === "" ? null : e.target.value })} placeholder={t("Empty: the chat's folder prompt is used")} />
      </label>
      <div className="form-row">
        <label>
          {t("Temperature")}
          <input type="number" min={0} max={2} step={0.05} value={s.temperature ?? ""} placeholder={t("engine")} onChange={(e) => set({ temperature: num(e.target.value) })} />
        </label>
        <label>
          {t("Top P")}
          <input type="number" min={0} max={1} step={0.05} value={s.top_p ?? ""} placeholder={t("engine")} onChange={(e) => set({ top_p: num(e.target.value) })} />
        </label>
        <label>
          {t("Thinking")}
          <select value={s.thinking ?? ""} onChange={(e) => set({ thinking: (e.target.value || null) as Thinking | null })}>
            {THINKING.map((item) => <option key={item.value} value={item.value}>{t(item.label)}</option>)}
          </select>
        </label>
      </div>
      <div className="form-row">
        <label>
          {t("Max tokens per reply")}
          <input type="number" min={16} step={256} value={s.max_tokens ?? ""} placeholder="4096" onChange={(e) => set({ max_tokens: num(e.target.value) })} />
        </label>
        <label>
          {t("Context hint")}
          <input type="number" min={512} step={1024} value={s.context_hint ?? ""} placeholder={t("none")} onChange={(e) => set({ context_hint: num(e.target.value) })} />
        </label>
      </div>
      <DeliveryControl value={s.delivery ?? null} inherited={t("leave as is")} onChange={(delivery) => set({ delivery })} />
      {normalDelivery(s.delivery) === null && <PaceControl value={s.pace ?? null} onChange={(pace) => set({ pace })} />}
      <div className="form-row">
        <label>
          {t("Suggested replies")}
          <select value={triState(s.suggestions)} onChange={(e) => set({ suggestions: fromTri(e.target.value) })}>
            <option value="">{t("Leave as is")}</option><option value="on">{t("on")}</option><option value="off">{t("off")}</option>
          </select>
        </label>
        <label>
          {t("Tools")}
          <select value={triState(s.tools)} onChange={(e) => set({ tools: fromTri(e.target.value) })}>
            <option value="">{t("Leave as is")}</option><option value="on">{t("on")}</option><option value="off">{t("off")}</option>
          </select>
        </label>
      </div>
      {s.suggestions && <SuggestOptionsControl value={s.suggest_options ?? SUGGEST_DEFAULTS} onChange={(suggest_options) => set({ suggest_options })} />}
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
        title={isNew ? t("New preset") : t("Edit {name}", { name: draft.name || t("preset") })}
        onClose={() => (initialDraft ? onClose() : setDraft(null))}
        width={620}
        footer={
          <>
            <Button onClick={() => (initialDraft ? onClose() : setDraft(null))}>{t("Cancel")}</Button>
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
              {t("Save preset")}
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
    <Modal title={t("Chat presets")} onClose={onClose} width={640}>
      <div className="stack">
        {error && <Notice tone="error">{error}</Notice>}
        <ul className="preset-list" aria-label={t("Presets")}>
          {view.presets.map((p) => (
            <li key={p.id} className="preset-row">
              <div className="preset-row-text">
                <span className="preset-row-name"><strong>{p.name}</strong> <span className="chip subtle">{p.builtin ? t("built-in") : t("yours")}</span></span>
                <span className="small muted">{p.description || presetSummary(p.settings)}</span>
              </div>
              <div className="row-actions">
                <Button size="sm" onClick={() => { onApply(p); onClose(); }}>{t("Use")}</Button>
                {p.builtin ? (
                  <Button size="sm" variant="ghost" icon="copy" aria-label={t("Copy {name}", { name: p.name })} title={t("Make an editable copy")} onClick={() => setDraft({ ...p, id: "", name: `${p.name} (copy)`, builtin: false })} />
                ) : (
                  <Button size="sm" variant="ghost" icon="pencil" aria-label={t("Edit {name}", { name: p.name })} title={t("Edit")} onClick={() => setDraft(p)} />
                )}
                <Button size="sm" variant="ghost" icon="trash" aria-label={p.builtin ? t("Hide {name}", { name: p.name }) : t("Delete {name}", { name: p.name })} title={p.builtin ? t("Hide (restore it any time)") : t("Delete")} disabled={busy} onClick={() => run(chatApi.presetDelete(p.id))} />
              </div>
            </li>
          ))}
        </ul>
        <div className="row-actions">
          <Button size="sm" icon="plus" onClick={() => setDraft({ id: "", name: "", description: "", settings: {}, builtin: false, created_at: "", updated_at: "" })}>{t("New preset")}</Button>
          {view.hidden.length > 0 && (
            <Button size="sm" variant="ghost" icon="refresh" disabled={busy} onClick={() => run(chatApi.presetsRestore())}>
              {view.hidden.length === 1 ? t("Restore {n} hidden built-in", { n: view.hidden.length }) : t("Restore {n} hidden built-ins", { n: view.hidden.length })}
            </Button>
          )}
        </div>

        <h3 className="card-title-sm">{t("App defaults")}</h3>
        <p className="small muted">{t("Used by every chat and folder that does not set its own.")}</p>
        <DeliveryControl label={t("Default delivery")} value={view.defaults.delivery ?? { ...WHOLE_DEFAULTS, mode: "stream" }} onChange={(delivery) => saveDefaults({ delivery })} />
        {!normalDelivery(view.defaults.delivery) && <PaceControl label={t("Default reading pace")} value={view.defaults.pace ?? 0} settleMs={PACE_SAVE_MS} onChange={(pace) => saveDefaults({ pace })} />}
        <Toggle label={t("Suggest replies in new chats")} checked={view.defaults.suggestions} disabled={busy} onChange={(e) => saveDefaults({ suggestions: e.target.checked })} />
        {view.defaults.suggestions && <SuggestOptionsControl value={view.defaults.suggest_options ?? SUGGEST_DEFAULTS} onChange={(suggest_options) => saveDefaults({ suggest_options })} />}
        <Toggle label={t("Clicking a suggestion sends it")} hint={t("Off: it goes in the message box first.")} checked={view.defaults.suggest_send} disabled={busy} onChange={(e) => saveDefaults({ suggest_send: e.target.checked })} />
        <label>
          {t("New chats start from")}
          <select value={view.defaults.new_chat_preset ?? ""} disabled={busy} onChange={(e) => saveDefaults({ new_chat_preset: e.target.value || null })}>
            <option value="">{t("No preset")}</option>
            {view.presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </div>
    </Modal>
  );
}
