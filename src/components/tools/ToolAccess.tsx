import { useState } from "react";
import { toolsApi, type Skill, type ToolRestriction, type ToolServerEntry, type ToolsView } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Modal, Notice } from "../ui";
import { RISK_TEXT } from "./ServerSetup";
import { changesFor, countSummary, skillChanges, type AccessRow } from "./access";
import "./toolReview.css";

type Choice = { action: ToolRestriction } | { action: "forget" | "disable"; row: AccessRow };
interface Props {
  rows: AccessRow[];
  revision: string;
  skills: Skill[] | undefined;
  busy: boolean;
  configure: (entry: ToolServerEntry) => void;
  change: (op: () => Promise<ToolsView>) => Promise<void>;
}

function ReviewChange({ plan, close, rows, revision, change, busy, skills }: Props & { plan: Choice; close: () => void }) {
  const [error, setError] = useState("");
  const clearing = plan.action === "clear_exceptions";
  const deleting = plan.action === "forget";
  const affected = "row" in plan ? [plan.row] : changesFor(plan.action, rows);
  const impact = clearing ? [] : skillChanges(skills ?? [], rows.filter(r => r.ready).map(r => r.id), affected.map(r => r.id));
  const description = {
    forget: "Remove saved setup", disable: "Disable server", clear_exceptions: "Clear named exceptions", pause_network: "Pause network servers",
  }[plan.action];

  async function apply() {
    setError("");
    try {
      await change(() => {
        if (plan.action === "forget") return toolsApi.settingRemove(plan.row.id, revision);
        if (plan.action === "disable") return toolsApi.settingSave({ ...plan.row.setting, enabled: false }, revision);
        return toolsApi.restrict(plan.action, revision);
      });
      close();
    } catch (e) { setError(errorText(e)); }
  }
  return <Modal title={description} onClose={() => { if (!busy) close(); }} footer={<>
    <Button disabled={busy} onClick={close}>Cancel</Button>
    <Button loading={busy} disabled={!affected.length} variant={deleting ? "danger" : "primary"} onClick={apply}>
      {deleting ? "Remove setup and saved keys" : "Confirm changes"}
    </Button>
  </>}>
    <div className="stack tool-review">
      {deleting ? <Notice tone="warn">This removes the server settings, including saved credentials, folder grants, exceptions and any custom command. It cannot be undone here. Installed packages and files stay on disk.</Notice>
        : clearing ? <p>Remove all named exceptions, including those on disabled servers. Local read-only calls can still run automatically. Other settings and credentials stay in place.</p>
        : <p>Disable the listed servers for future runs. Saved keys and settings stay in place.</p>}
      <ul>{affected.map(r => <li key={r.id}>
        <strong>{r.name}</strong> · {r.id} · {r.network}
        {clearing && <> · {r.setting.auto_approve.join(", ")}{!r.setting.enabled && " (disabled)"}</>}
        {deleting && <> · {Object.keys(r.setting.env).length} environment entries · {r.setting.dirs.length} folders</>}
      </li>)}</ul>
      {impact.length > 0 && <div><strong>Skill changes</strong><ul>{impact.map((s,i) => <li key={i}>
        {s.name} · {s.missing.length ? "Will need " + s.missing.map(m => m.split("|").join(" or ")).join(", ") : "Will use " + s.after.join(", ")}
      </li>)}</ul></div>}
      {!skills && !clearing && <p>Skill requirements are unavailable.</p>}
      <Notice>Running calls and other apps keep their current settings. Update external clients separately. Merging a generated file can leave old entries in place.</Notice>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  </Modal>;
}

export function ToolAccess(props: Props) {
  const { rows, configure, busy } = props;
  const [plan, setPlan] = useState<Choice | null>(null);
  const [copy, setCopy] = useState("");
  const [filter, setFilter] = useState("all");
  const enabled = rows.filter(r => r.setting.enabled);
  const network = changesFor("pause_network", rows);
  const exceptions = changesFor("clear_exceptions", rows);
  const visible = rows.filter(r => filter === "all" || (filter === "network" && network.includes(r)) ||
    (filter === "issues" && !r.ready && r.setting.enabled) || (filter === "custom" && !r.entry) ||
    (filter === "exceptions" && exceptions.includes(r)) || (filter === "folders" && r.setting.dirs.length > 0));
  const summary = countSummary(rows);
  return <div className="tool-review stack">
    <div className="row">
      <strong>{enabled.length} enabled</strong>
      <Badge tone={network.length ? "warn" : "neutral"}>{network.length} network or cloud</Badge>
      <Badge tone={exceptions.length ? "warn" : "neutral"}>{exceptions.length} with exceptions</Badge>
      {enabled.some(r => !r.ready) && <Badge tone="bad">{enabled.filter(r => !r.ready).length} need attention</Badge>}
      <span className="spacer" />
      <Button size="sm" disabled={busy || !network.length} onClick={() => setPlan({ action: "pause_network" })}>Pause network servers</Button>
      <Button size="sm" disabled={busy || !exceptions.length} onClick={() => setPlan({ action: "clear_exceptions" })}>Clear named exceptions</Button>
    </div>
    <details>
      <summary>Review saved access ({rows.length})</summary>
      <div className="stack">
        <p className="small muted">Destinations reflect catalog defaults, known service settings and custom declarations. They cannot guarantee isolation. Unknown commands and extra arguments can change access.</p>
        <p className="small">Local catalog tools that only read can run automatically for a local model. Named exceptions also bypass prompts. Off-device models always require approval for MCP calls.</p>
        <div className="row">
          <select aria-label="Saved access" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">All saved setups</option><option value="network">Enabled network or cloud</option>
            <option value="issues">Enabled with problems</option><option value="exceptions">With exceptions</option>
            <option value="custom">Custom or unknown</option><option value="folders">With folders</option>
          </select>
          <Button size="sm" icon="copy" title={summary} onClick={async () => {
            try { await navigator.clipboard.writeText(summary); setCopy("Copied counts only. No names, paths or keys."); }
            catch { setCopy("Could not copy the summary."); }
          }}>Copy counts only</Button>
          <span className="small muted" role="status">{copy}</span>
        </div>
        {!visible.length && <p>No matching saved setups.</p>}
        {visible.map(r => <section className="tool-access-row" key={r.id} aria-label={`Saved access for ${r.name}`}>
          <div className="row">
            <strong>{r.name}</strong>
            {!r.entry && <Badge tone="warn">{r.setting.custom ? "Custom" : "Unknown"}</Badge>}
            <span className="small muted">{r.id} · {r.setting.enabled ? "Enabled" : "Disabled"} · {r.network} · {RISK_TEXT[r.risk]}</span>
            <span className="spacer" />
            {r.entry && <Button size="sm" disabled={busy} onClick={() => configure(r.entry!)}>Edit setup</Button>}
            {r.setting.enabled && <Button size="sm" disabled={busy} onClick={() => setPlan({ action: "disable", row: r })}>Disable</Button>}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPlan({ action: "forget", row: r })}>Remove setup</Button>
          </div>
          {r.setting.auto_approve.length > 0 && <p className="small warn-text">Named exceptions · {r.setting.auto_approve.join(", ")}</p>}
          {!!r.setting.extra_args.length && <p className="small warn-text">{r.setting.extra_args.length} extra arguments. Check their effect before use.</p>}
          {!!Object.keys(r.setting.env).length && <p className="small">Environment names · {Object.keys(r.setting.env).join(", ")}</p>}
          {!!r.setting.dirs.length && <p className="small">Folders · {r.setting.dirs.join(", ")}</p>}
          {r.setting.file && !r.problems.length && <p className="small">File · {r.setting.file}</p>}
          {r.missing && <p className="small warn-text">Missing runtime · {r.missing}</p>}
          {[...r.problems, ...r.warnings].map((w,i) => <p className="small warn-text" key={i}>{w}</p>)}
        </section>)}
      </div>
    </details>
    {plan && <ReviewChange {...props} plan={plan} close={() => setPlan(null)} />}
  </div>;
}
