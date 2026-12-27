import { useState } from "react";
import { ENGINE_NAMES, totalContext, type Profile } from "../../lib/api";
import { num } from "../../lib/format";
import { joinArgs, rowsFrom, type KvRow } from "./AdvancedEditor";
import { Button, Modal, Notice, TableWrap } from "../ui";
import "./drafts.css";

/** A page-local snapshot. Keep incomplete rows and unparsed text exactly as the user left them. */
export interface Draft {
  profile: Profile;
  argsText: string;
  argsDirty: boolean;
  extraRows: KvRow[];
  envRows: KvRow[];
}

export function fromProfile(profile: Profile): Draft {
  return { profile, argsText: joinArgs(profile.args), argsDirty: false, extraRows: rowsFrom(profile.extra), envRows: rowsFrom(profile.env) };
}

type Field = keyof Profile;
const LABELS: Record<Field, string> = {
  name: "Name", engine: "Engine", model: "Model", context: "Context", parallel: "Parallel", gpu_layers: "GPU layers",
  kv_cache: "KV cache", kv_cache_v: "Value cache", flash_attention: "Flash attention", thinking: "Thinking", port: "Port",
  own_server: "Own server", cpu_moe: "MoE experts on CPU", experts: "Experts per token", batch: "Batch", ubatch: "Physical batch",
  threads: "Threads", threads_batch: "Batch threads", fit_target: "Fit target", mlock: "Lock in RAM", no_mmap: "No mmap",
  tensor_split: "Tensor split", main_gpu: "Main GPU", mmproj: "Vision projector", draft_model: "Draft model",
  draft_max: "Draft max", draft_min: "Draft min", spec_type: "Speculative type", moe_cache_mib: "MoE expert cache",
  cache_ram_mib: "Prompt cache RAM", temperature: "Temperature", top_k: "Top K", top_p: "Top P", min_p: "Min P",
  repeat_penalty: "Repeat penalty", extra: "Extra flags", args: "Raw arguments", env: "Environment variables",
  allow_loader_env: "Allow PATH and library variables",
};

// Copy only typed performance and request settings. Do not transfer local files, bind ports,
// raw command options, loader permissions, identity, or engine-specific environment variables.
const TRANSFERABLE = new Set<Field>([
  "context", "parallel", "gpu_layers", "kv_cache", "kv_cache_v", "flash_attention", "thinking",
  "cpu_moe", "experts", "batch", "ubatch", "threads", "threads_batch", "fit_target", "mlock", "no_mmap",
  "tensor_split", "main_gpu", "draft_max", "draft_min", "spec_type", "moe_cache_mib", "cache_ram_mib",
  "temperature", "top_k", "top_p", "min_p", "repeat_penalty",
]);

function value(draft: Draft, field: Field) {
  if (field === "args") return draft.argsText;
  if (field === "env") return draft.envRows;
  if (field === "extra") return draft.extraRows;
  if (["own_server", "allow_loader_env", "mlock", "no_mmap"].includes(field)) return !!draft.profile[field];
  return draft.profile[field] ?? null;
}

export function changedFields(a: Draft, b: Draft) {
  return (Object.keys(LABELS) as Field[]).filter((key) => JSON.stringify(value(a, key)) !== JSON.stringify(value(b, key)));
}

function display(draft: Draft, key: Field) {
  const v = value(draft, key);
  if (key === "args") return draft.argsText ? "Set (hidden)" : "None";
  if (key === "env" || key === "extra") {
    const n = key === "env" ? draft.envRows.length : draft.extraRows.length;
    return n ? `${n} ${n === 1 ? "row" : "rows"} (hidden)` : "None";
  }
  if (key === "engine") return ENGINE_NAMES[draft.profile.engine] ?? draft.profile.engine;
  if (key === "kv_cache_v" && v == null) return "Same as key";
  if (v === null || v === "") return key === "model" || key === "name" ? "Empty" : "Default";
  if (typeof v === "boolean") return v ? "On" : "Off";
  if (typeof v === "number" && Number.isInteger(v)) return num(v);
  return String(v);
}

/** Restore fields against the user's own baseline, or transfer a safe subset from another profile. */
function withFields(target: Draft, source: Draft, fields: Field[]): Draft {
  const next = { ...target, profile: { ...target.profile } };
  for (const key of fields) {
    if (key === "args") {
      next.argsText = source.argsText;
      next.argsDirty = source.argsDirty;
    }
    if (key === "env") next.envRows = source.envRows;
    if (key === "extra") next.extraRows = source.extraRows;
    Object.assign(next.profile, { [key]: source.profile[key] });
  }
  return next;
}

function contextSummary(p: Profile) {
  const tokens = totalContext(p);
  return `${tokens == null ? "Auto context" : num(tokens) + " total tokens"} · ${p.parallel === "auto" ? "Auto slots" : num(p.parallel) + (p.parallel === 1 ? " slot" : " slots")} · thinking ${p.thinking}`;
}

function Comparison({ profiles, draft, original, onApply, onClose }: {
  profiles: Profile[]; draft: Draft; original: string | null; onApply: (next: Draft) => void; onClose: () => void;
}) {
  const sources = profiles.filter((p) => p.name !== original);
  const [name, setName] = useState(sources[0]?.name ?? "");
  const [selected, setSelected] = useState<Field[]>([]);
  const chosen = sources.find((p) => p.name === name);
  if (!chosen) return null;
  const sameEngine = chosen.engine === draft.profile.engine;
  const source = fromProfile(chosen);
  const fields = changedFields(draft, source);
  return (
    <Modal title="Compare settings" onClose={onClose} width={780} className="profile-differences"
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        {sameEngine && (
          <Button variant="primary" disabled={!selected.length} onClick={() => onApply(withFields(draft, source, selected.filter((k) => TRANSFERABLE.has(k))))}>
            Apply {selected.length} {selected.length === 1 ? "setting" : "settings"}
          </Button>
        )}
      </>}>
      <div className="stack">
        <label>Source profile
          <select value={name} onChange={(e) => { setName(e.target.value); setSelected([]); }}>
            {sources.map((p) => <option key={p.name} value={p.name}>{p.name} · {ENGINE_NAMES[p.engine]}</option>)}
          </select>
        </label>
        <div className="small">
          <p><strong>Draft</strong> · {contextSummary(draft.profile)}</p>
          <p><strong>Source</strong> · {contextSummary(chosen)}</p>
        </div>
        {draft.profile.thinking !== chosen.thinking && <Notice tone="warn">Thinking differs. Use the same thinking setting for an engine comparison.</Notice>}
        {sameEngine ? (
          <p className="small muted">Choose settings to copy into the draft. Identity, ports, model files, raw arguments, extra flags and environment stay with each profile. Nothing is saved or started.</p>
        ) : <Notice>Different engines have different options. This comparison is read-only.</Notice>}
        <TableWrap maxHeight={410}>
          <table aria-label="Different settings">
            <thead><tr><th>Setting</th><th>Draft</th><th>Source</th>{sameEngine && <th>Use</th>}</tr></thead>
            <tbody>
              {fields.map((key) => (
                <tr key={key}>
                  <th scope="row">{LABELS[key]}</th>
                  <td>{display(draft, key)}</td>
                  <td>{display(source, key)}</td>
                  {sameEngine && <td>{TRANSFERABLE.has(key) && (
                    <input type="checkbox" aria-label={`Use ${LABELS[key]}`} checked={selected.includes(key)}
                      onChange={(e) => setSelected(e.target.checked ? [...selected, key] : selected.filter((k) => k !== key))} />
                  )}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </div>
    </Modal>
  );
}

export type RestorePoint = { draft: Draft; after: Draft; label: string };

/** Restore the fields affected by that action only, preserving anything typed since. */
export function undoDraft(draft: Draft, previous: RestorePoint | null) {
  if (!previous) return null;
  const edited = changedFields(draft, previous.after);
  const fields = changedFields(previous.draft, previous.after).filter((key) => !edited.includes(key));
  return fields.length ? withFields(draft, previous.draft, fields) : null;
}
export type HeldDraft = { id: number; draft: Draft; original: string | null; baseline: Draft; previous: RestorePoint | null };

export function HeldDrafts({ drafts, onResume, onDismiss }: {
  drafts: HeldDraft[]; onResume: (held: HeldDraft) => void; onDismiss: (held: HeldDraft) => void;
}) {
  if (!drafts.length) return null;
  return (
    <section className="profile-held stack" aria-label="Unsaved drafts">
      <h2>Unsaved drafts</h2>
      <p className="small muted">Kept in memory until you leave Profiles.</p>
      {drafts.map((held) => {
        const p = held.draft.profile;
        const label = p.name || "Untitled";
        return (
          <div key={held.id} className="row">
            <div className="truncate">
              <strong>{label}</strong>
              <div className="small muted">{ENGINE_NAMES[p.engine]} · {contextSummary(p)}</div>
            </div>
            <Button size="sm" aria-label={`Resume ${label}`} onClick={() => onResume(held)}>Resume</Button>
            <Button size="sm" variant="ghost" icon="x" aria-label={`Discard ${label}`} onClick={() => {
              if (window.confirm(`Discard the unsaved draft “${label}”? Saved profiles will stay unchanged.`)) onDismiss(held);
            }} />
          </div>
        );
      })}
    </section>
  );
}

export function spellingClash(profiles: Profile[], name: string) {
  return profiles.find((p) => p.name !== name && p.name.toLowerCase() === name.toLowerCase());
}

export function DraftReview({ profiles, draft, baseline, original, previous, apply }: {
  profiles: Profile[]; draft: Draft; baseline: Draft; original: string | null; previous: RestorePoint | null;
  apply: (next: Draft, label: string) => void;
}) {
  const [comparing, setComparing] = useState(false);
  const fields = changedFields(draft, baseline);
  const restored = undoDraft(draft, previous);
  const spelling = spellingClash(profiles, draft.profile.name);
  const clash = profiles.find((p) => p.name !== original && p.name === draft.profile.name);
  const canCompare = profiles.some((p) => p.name !== original);
  if (!canCompare && !fields.length && !restored && !clash && !spelling) return null;
  return (
    <div className="profile-differences">
      <div className="row">
        {canCompare && <Button size="sm" onClick={() => setComparing(true)}>Compare settings</Button>}
        {previous && restored && (
          <Button size="sm" onClick={() => apply(restored, previous.label === "Redo" ? "Undo" : "Redo")}>{previous.label}</Button>
        )}
        {fields.length > 0 && <Button size="sm" variant="ghost" onClick={() => apply(baseline, "Undo revert")}>Revert draft</Button>}
      </div>
      {spelling && (
        <Notice tone="warn">
          <p>Changing capitalization alone could replace “{spelling.name}”. Keep its spelling or pick a distinct name.</p>
          <Button size="sm" onClick={() => apply({ ...draft, profile: { ...draft.profile, name: spelling.name } }, "Undo spelling")}>Keep saved spelling</Button>
        </Notice>
      )}
      {clash && <Notice tone="warn">Another saved profile already uses this name. Pick a different name to keep both.</Notice>}
      {!!fields.length && (
        <details>
          <summary>{fields.length} unsaved {fields.length === 1 ? "change" : "changes"}</summary>
          <TableWrap maxHeight={290}>
            <table aria-label="Unsaved settings">
              <thead><tr><th>Setting</th><th>{original ? "Saved" : "Initial"}</th><th>Draft</th><th>Action</th></tr></thead>
              <tbody>{fields.map((key) => (
                <tr key={key}>
                  <th scope="row">{LABELS[key]}</th>
                  <td>{display(baseline, key)}</td>
                  <td>{display(draft, key)}</td>
                  <td><Button size="sm" variant="ghost" aria-label={`Restore ${LABELS[key]}`}
                    onClick={() => apply(withFields(draft, baseline, [key]), "Undo restore")}>Restore</Button></td>
                </tr>
              ))}</tbody>
            </table>
          </TableWrap>
        </details>
      )}
      {comparing && canCompare && (
        <Comparison draft={draft} profiles={profiles} original={original} onClose={() => setComparing(false)}
          onApply={(next) => { setComparing(false); apply(next, "Undo transfer"); }} />
      )}
    </div>
  );
}
