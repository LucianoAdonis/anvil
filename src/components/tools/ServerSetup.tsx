// One catalog server: its card on the Tools page, and the drawer that configures it (environment
// variables, allowed folders, the file it opens, extra arguments, tools that run without asking).
import { useState } from "react";
import { toolsApi, type ToolDraft } from "../../lib/api";
import { errorText } from "../../lib/format";
import type { ToolNetwork, ToolRisk, ToolServerEntry, ToolServerSetting } from "../../lib/api";
import { Badge, Button, Card, Chip, Drawer, Notice, TextArea, TextInput, Toggle, type Tone } from "../ui";
import ToolServerIcon from "./ToolServerIcon";
import { useExperience } from "../../lib/experience";

export const NETWORK_TEXT: Record<ToolNetwork, string> = {
  local: "Local by default",
  internet: "Can reach other computers",
  cloud: "Sends data to a vendor's service",
};
const NETWORK_TONE: Record<ToolNetwork, Tone> = { local: "ok", internet: "warn", cloud: "bad" };
export const RISK_TEXT: Record<ToolRisk, string> = { read: "reads", write: "writes files", execute: "runs code", browse: "browses" };

export function blankSetting(id: string): ToolServerSetting {
  return { id, enabled: false, env: {}, dirs: [], file: null, extra_args: [], auto_approve: [], custom: null };
}

export function ServerCard({ entry, setting, problems, busy, missing, onToggle, onConfigure, onInstall, onTest }: {
  entry: ToolServerEntry;
  setting: ToolServerSetting | null;
  problems: string[];
  busy: boolean;
  missing: string | null;
  onToggle: (on: boolean) => void;
  onConfigure: () => void;
  onInstall: () => void;
  onTest: () => void;
}) {
  const enabled = !!setting?.enabled;
  const blocked = enabled && problems.length > 0;
  return (
    // A row of the catalog: logo | name | what it does | network, risk and runtime | actions | switch.
    <Card className="tool-card server-row" selected={enabled} aria-label={entry.name}>
      <ToolServerIcon id={entry.id} name={entry.name} size={32} />
      <div className="tool-card-name">
        <h3>{entry.name}</h3>
        <span className="small muted">{entry.publisher}</span>
      </div>
      <p className="small tool-card-summary">{entry.summary}</p>
      <div className="tool-card-badges">
        <Badge tone={NETWORK_TONE[entry.network]} dot title={NETWORK_TEXT[entry.network]}>{entry.network}</Badge>
        <Badge tone={entry.risk === "read" ? "neutral" : entry.risk === "write" ? "warn" : "bad"}>{RISK_TEXT[entry.risk]}</Badge>
        <Chip>{entry.runtime}</Chip>
        <Chip>{entry.license}</Chip>
        {entry.needs_api_key && <Badge tone="warn">API key</Badge>}
        {entry.status === "archived" && <Badge tone="bad">archived</Badge>}
      </div>
      <div className="tool-card-actions">
        <Button size="sm" icon="settings" disabled={busy} onClick={onConfigure}>Configure</Button>
        <Button size="sm" icon="download" onClick={onInstall}>Install</Button>
        <Button size="sm" icon="play" onClick={onTest} disabled={busy || !!missing || problems.length > 0} title={problems.length > 0 ? problems.join(" ") : "Start it and list its tools"}>Test</Button>
        <a className="small" href={entry.homepage} target="_blank" rel="noreferrer">Source</a>
      </div>
      <div className="tool-card-switch">
        <Toggle label={<span className="sr-only">Enable {entry.name}</span>} checked={enabled} disabled={busy} onChange={(e) => onToggle(e.target.checked)} aria-label={`Enable ${entry.name}`} />
      </div>
      {missing && <div className="tool-card-note"><Notice tone="warn">Missing runtime · {missing}</Notice></div>}
      {blocked && <div className="tool-card-note"><Notice tone="warn">{problems.join(" ")}</Notice></div>}
    </Card>
  );
}

function lines(v: string): string[] {
  return v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

export function ServerDrawer({ entry, setting, onSave, onClose, enabling = false }: {
  entry: ToolServerEntry;
  setting: ToolServerSetting;
  enabling?: boolean;
  onSave: (s: ToolServerSetting) => Promise<void>;
  onClose: () => void;
}) {
  const [s, setS] = useState<ToolServerSetting>({ ...setting, enabled: enabling || setting.enabled });
  const [review, setReview] = useState<{ draft: ToolServerSetting; result: ToolDraft } | null>(null);
  const [dirs, setDirs] = useState(setting.dirs.join("\n"));
  const [extra, setExtra] = useState(setting.extra_args.join("\n"));
  const [auto, setAuto] = useState(setting.auto_approve.join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Experts see the command without unfolding it.
  const { isExpert } = useExperience();
  const takesDirs = entry.args.some((a) => a === "{dirs}" || a === "{dir}");
  const takesFile = entry.args.includes("{file}");

  function draft() {
    return { ...s, dirs: lines(dirs), extra_args: lines(extra), auto_approve: Array.from(new Set(auto.split(",").map(t => t.trim()).filter(Boolean))) };
  }
  async function inspect() {
    setSaving(true);
    setError(null);
    try {
      const current = draft();
      const result = await toolsApi.settingReview(current);
      if (result.id !== current.id) throw new Error("This preview belongs to a different server. Review the setup again.");
      setReview({ draft: current, result });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      if (s.enabled && (!review || !review.result.line || review.result.problems.length)) return;
      await onSave(review?.draft ?? draft());
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer
      title={entry.name}
      width={580}
      subtitle={`${entry.publisher}, ${entry.license}`}
      onClose={() => { if (!saving) onClose(); }}
      actions={review ? <>
        <Button disabled={saving} onClick={() => { setReview(null); setError(null); }}>Edit settings</Button>
        <Button variant="primary" icon="check" loading={saving} disabled={s.enabled && (!review.result.line || !!review.result.problems.length)} onClick={save}>{s.enabled ? "Confirm and save" : "Save disabled"}</Button>
      </> : <>
        {!s.enabled && <Button disabled={saving} onClick={save}>Save</Button>}
        <Button variant="primary" loading={saving} onClick={inspect}>Review settings</Button>
      </>}
    >
      <div className="stack tool-review">
        {error && <Notice tone="error">{error}</Notice>}
        {review ? <ReviewDraft initial={setting} {...review} /> : <fieldset disabled={saving} className="stack">
        <p className="small" style={{ margin: 0 }}>{entry.summary}</p>
        <Notice tone={entry.network === "local" ? "info" : "warn"}>
          <strong>{NETWORK_TEXT[entry.network]}.</strong> {entry.privacy}
        </Notice>
        <Toggle label="Enabled" hint="Enabled servers go into the client configs and can be picked in Chat." checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />
        {entry.env.map((v) => (
          <TextInput
            key={v.name}
            label={<>{v.name}{v.required && <span className="muted"> (required)</span>}</>}
            hint={`${v.description}${v.default ? ` Default: ${v.default}.` : ""}${v.secret ? " Stored in tools.json in your Anvil home; left out of client configs unless you include keys." : ""}`}
            type={v.secret ? "password" : "text"}
            autoComplete="off"
            value={s.env[v.name] ?? ""}
            placeholder={v.default ?? ""}
            onChange={(e) => setS({ ...s, env: { ...s.env, [v.name]: e.target.value } })}
          />
        ))}
        {takesDirs && (
          <TextArea label="Allowed folders" hint={entry.args.includes("{dir}") ? "One full folder path." : "One full local path per line. Include only folders this server needs."} rows={3} value={dirs} onChange={(e) => setDirs(e.target.value)} placeholder="C:\Users\you\Documents\notes" />
        )}
        {takesFile && (
          <TextInput label="File" hint="The database file the server opens." value={s.file ?? ""} onChange={(e) => setS({ ...s, file: e.target.value || null })} />
        )}
        <TextArea label="Extra arguments" hint={entry.args.includes("{dirs}") ? "Leave empty. List every folder above." : "One per line. Never put secrets in arguments. They appear in commands and client settings."} rows={2} value={extra} onChange={(e) => setExtra(e.target.value)} />
        <TextInput label="Run without asking" hint="Comma-separated tool names. These can bypass prompts with local models, including writes and network calls. Exported to Cline as autoApprove." value={auto} onChange={(e) => setAuto(e.target.value)} />
        <details open={isExpert}>
          <summary className="small">Command and notes</summary>
          <pre className="console">{[entry.command, ...entry.args].join(" ")}</pre>
          <ul className="small">
            {entry.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
          <p className="small muted">
            Sources:{" "}
            {entry.sources.map((u, i) => (
              <span key={u}>{i > 0 && ", "}<a href={u} target="_blank" rel="noreferrer">{u.replace(/^https:\/\//, "")}</a></span>
            ))}
          </p>
        </details>
        </fieldset>}
      </div>
    </Drawer>
  );
}

function ReviewDraft({ initial, draft, result }: { initial: ToolServerSetting; draft: ToolServerSetting; result: ToolDraft }) {
  const changed = Object.keys(draft.env).filter(key => draft.env[key] !== initial.env[key]);
  const added = draft.auto_approve.filter(name => !initial.auto_approve.includes(name));
  const removed = initial.auto_approve.filter(name => !draft.auto_approve.includes(name));
  const addedDirs = draft.dirs.filter(dir => !initial.dirs.includes(dir));
  const removedDirs = initial.dirs.filter(dir => !draft.dirs.includes(dir));
  return <div className="stack" aria-label="Server settings review">
    <strong>{draft.enabled ? "Enabled after save" : "Disabled after save"} · {NETWORK_TEXT[result.network]}</strong>
    {result.problems.map((problem,i) => <Notice tone="error" key={i}>{problem}</Notice>)}
    {!draft.enabled && <p>Incomplete settings can be saved while disabled.</p>}
    {result.line && <>
      <span className="small">Launch command after save</span>
      <pre className="console">{result.line}</pre>
    </>}
    {!!result.env.length && <p>Environment names · {result.env.join(", ")}</p>}
    {!!changed.length && <p>Changed values · {changed.join(", ")}</p>}
    {!!addedDirs.length && <p>New folders · {addedDirs.join(", ")}</p>}
    {!!removedDirs.length && <p>Removed folders · {removedDirs.join(", ")}</p>}
    {!!added.length && <p>New named exceptions · {added.join(", ")}</p>}
    {!!removed.length && <p>Revoked exceptions · {removed.join(", ")}</p>}
    {!!draft.auto_approve.length && !added.length && <p>Named exceptions · {draft.auto_approve.join(", ")}</p>}
    {result.warnings.map((warning,i) => <Notice tone="warn" key={i}>{warning}</Notice>)}
    <p className="small muted">Saving updates tools.json for future runs. It never starts a server or changes other apps. Environment values are saved in plain text.</p>
  </div>;
}
