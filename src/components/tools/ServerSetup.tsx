// One catalog server: its card on the Tools page, and the drawer that configures it (environment
// variables, allowed folders, the file it opens, extra arguments, tools that run without asking).
import { useState } from "react";
import type { ToolNetwork, ToolRisk, ToolServerEntry, ToolServerSetting } from "../../lib/api";
import { Badge, Button, Card, Chip, Drawer, Notice, TextArea, TextInput, Toggle, type Tone } from "../ui";
import ToolServerIcon from "./ToolServerIcon";
import { useExperience } from "../../lib/experience";

export const NETWORK_TEXT: Record<ToolNetwork, string> = {
  local: "Local: nothing leaves this PC",
  internet: "Internet: reaches the sites the agent asks for",
  cloud: "Cloud: sends data to a vendor's service",
};
const NETWORK_TONE: Record<ToolNetwork, Tone> = { local: "ok", internet: "warn", cloud: "bad" };
export const RISK_TEXT: Record<ToolRisk, string> = { read: "reads", write: "writes files", execute: "runs code", browse: "browses" };

export function blankSetting(id: string): ToolServerSetting {
  return { id, enabled: false, env: {}, dirs: [], file: null, extra_args: [], auto_approve: [], custom: null };
}

export function ServerCard({ entry, setting, problems, onToggle, onConfigure, onInstall, onTest }: {
  entry: ToolServerEntry;
  setting: ToolServerSetting | null;
  problems: string[];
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
        <Button size="sm" icon="settings" onClick={onConfigure}>Configure</Button>
        <Button size="sm" icon="download" onClick={onInstall}>Install</Button>
        <Button size="sm" icon="play" onClick={onTest} disabled={problems.length > 0} title={problems.length > 0 ? problems.join(" ") : "Start it and list its tools"}>Test</Button>
        <a className="small" href={entry.homepage} target="_blank" rel="noreferrer">Source</a>
      </div>
      <div className="tool-card-switch">
        <Toggle label={<span className="sr-only">Enable {entry.name}</span>} checked={enabled} onChange={(e) => onToggle(e.target.checked)} aria-label={`Enable ${entry.name}`} />
      </div>
      {blocked && <div className="tool-card-note"><Notice tone="warn">{problems.join(" ")}</Notice></div>}
    </Card>
  );
}

function lines(v: string): string[] {
  return v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

export function ServerDrawer({ entry, setting, onSave, onClose }: {
  entry: ToolServerEntry;
  setting: ToolServerSetting;
  onSave: (s: ToolServerSetting) => Promise<void>;
  onClose: () => void;
}) {
  const [s, setS] = useState<ToolServerSetting>(setting);
  const [dirs, setDirs] = useState(setting.dirs.join("\n"));
  const [extra, setExtra] = useState(setting.extra_args.join("\n"));
  const [auto, setAuto] = useState(setting.auto_approve.join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Experts see the command without unfolding it.
  const { isExpert } = useExperience();
  const takesDirs = entry.args.some((a) => a === "{dirs}" || a === "{dir}");
  const takesFile = entry.args.includes("{file}");

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await onSave({ ...s, dirs: lines(dirs), extra_args: lines(extra), auto_approve: auto.split(",").map((x) => x.trim()).filter(Boolean) });
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer
      title={entry.name}
      subtitle={`${entry.publisher}, ${entry.license}`}
      onClose={onClose}
      actions={<Button variant="primary" icon="check" loading={saving} onClick={save}>Save</Button>}
    >
      <div className="stack">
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
          <TextArea label="Allowed folders" hint="One full path per line. The server can only use these folders (and what is inside them)." rows={3} value={dirs} onChange={(e) => setDirs(e.target.value)} placeholder="C:\Users\you\Documents\notes" />
        )}
        {takesFile && (
          <TextInput label="File" hint="The database file the server opens." value={s.file ?? ""} onChange={(e) => setS({ ...s, file: e.target.value || null })} />
        )}
        <TextArea label="Extra arguments" hint="One per line, added after the catalog arguments (for Docker, before the image)." rows={2} value={extra} onChange={(e) => setExtra(e.target.value)} />
        <TextInput label="Run without asking" hint="Tool names, comma separated. In Anvil's chat these run without the Allow prompt; Cline gets them as autoApprove. Read-only local tools never ask anyway." value={auto} onChange={(e) => setAuto(e.target.value)} />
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
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Drawer>
  );
}
