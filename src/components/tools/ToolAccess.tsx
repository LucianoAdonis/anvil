import { useState } from "react";
import { toolsApi, type Skill, type ToolRestriction, type ToolServerEntry, type ToolsView } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Modal, Notice } from "../ui";
import { RISK_TEXT } from "./ServerSetup";
import { changesFor, countSummary, skillChanges, type AccessRow } from "./access";
import "./toolReview.css";
import { t } from "../../lib/i18n";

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
    forget: t("Remove saved setup"), disable: t("Disable server"), clear_exceptions: t("Clear named exceptions"), pause_network: t("Pause network servers"),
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
    <Button disabled={busy} onClick={close}>{t("Cancel")}</Button>
    <Button loading={busy} disabled={!affected.length} variant={deleting ? "danger" : "primary"} onClick={apply}>
      {deleting ? t("Remove setup and saved keys") : t("Confirm changes")}
    </Button>
  </>}>
    <div className="stack tool-review">
      {deleting ? <Notice tone="warn">{t("This removes the server settings, including saved credentials, folder grants, exceptions and any custom command. It cannot be undone here. Installed packages and files stay on disk.")}</Notice>
        : clearing ? <p>{t("Remove all named exceptions, including those on disabled servers. Local read-only calls can still run automatically. Other settings and credentials stay in place.")}</p>
        : <p>{t("Disable the listed servers for future runs. Saved keys and settings stay in place.")}</p>}
      <ul>{affected.map(r => <li key={r.id}>
        <strong>{r.name}</strong> · {r.id} · {t(r.network)}
        {clearing && <>{" · "}{!r.setting.enabled ? t("{auto_approve} (disabled)", { auto_approve: r.setting.auto_approve.join(", ") }) : r.setting.auto_approve.join(", ")}</>}
        {deleting && <>{" · "}{t("{n} environment entries", { n: Object.keys(r.setting.env).length })}{" · "}{t("{n} folders", { n: r.setting.dirs.length })}</>}
      </li>)}</ul>
      {impact.length > 0 && <div><strong>{t("Skill changes")}</strong><ul>{impact.map((s,i) => <li key={i}>
        {s.name}
        {" · "}
        {s.missing.length ? t("Will need {missing}", { missing: s.missing.map(m => m.split("|").join(" or ")).join(", ") }) : t("Will use {after}", { after: s.after.join(", ") })}
      </li>)}</ul></div>}
      {!skills && !clearing && <p>{t("Skill requirements are unavailable.")}</p>}
      <Notice>{t("Running calls and other apps keep their current settings. Update external clients separately. Merging a generated file can leave old entries in place.")}</Notice>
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
      <strong>{t("{n} enabled", { n: enabled.length })}</strong>
      <Badge tone={network.length ? "warn" : "neutral"}>{t("{n} network or cloud", { n: network.length })}</Badge>
      <Badge tone={exceptions.length ? "warn" : "neutral"}>{t("{n} with exceptions", { n: exceptions.length })}</Badge>
      {enabled.some(r => !r.ready) && <Badge tone="bad">{t("{n} need attention", { n: enabled.filter(r => !r.ready).length })}</Badge>}
      <span className="spacer" />
      <Button size="sm" disabled={busy || !network.length} onClick={() => setPlan({ action: "pause_network" })}>{t(t("Pause network servers"))}</Button>
      <Button size="sm" disabled={busy || !exceptions.length} onClick={() => setPlan({ action: "clear_exceptions" })}>{t(t("Clear named exceptions"))}</Button>
    </div>
    <details>
      <summary>{t("Review saved access ({n})", { n: rows.length })}</summary>
      <div className="stack">
        <p className="small muted">{t("Destinations reflect catalog defaults, known service settings and custom declarations. They cannot guarantee isolation. Unknown commands and extra arguments can change access.")}</p>
        <p className="small">{t("Local catalog tools that only read can run automatically for a local model. Named exceptions also bypass prompts. Off-device models always require approval for MCP calls.")}</p>
        <div className="row">
          <select aria-label={t("Saved access")} value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">{t("All saved setups")}</option><option value="network">{t("Enabled network or cloud")}</option>
            <option value="issues">{t("Enabled with problems")}</option><option value="exceptions">{t("With exceptions")}</option>
            <option value="custom">{t("Custom or unknown")}</option><option value="folders">{t("With folders")}</option>
          </select>
          <Button size="sm" icon="copy" title={summary} onClick={async () => {
            try { await navigator.clipboard.writeText(summary); setCopy(t("Copied counts only. No names, paths or keys.")); }
            catch { setCopy(t("Could not copy the summary.")); }
          }}>{t("Copy counts only")}</Button>
          <span className="small muted" role="status">{copy}</span>
        </div>
        {!visible.length && <p>{t("No matching saved setups.")}</p>}
        {visible.map(r => <section className="tool-access-row" key={r.id} aria-label={t("Saved access for {name}", { name: r.name })}>
          <div className="row">
            <strong>{r.name}</strong>
            {!r.entry && <Badge tone="warn">{r.setting.custom ? t("Custom") : t("Unknown")}</Badge>}
            <span className="small muted">{r.id}{" · "}{r.setting.enabled ? t("Enabled") : t("Disabled")}{" · "}{t(r.network)}{" · "}{t(RISK_TEXT[r.risk])}</span>
            <span className="spacer" />
            {r.entry && <Button size="sm" disabled={busy} onClick={() => configure(r.entry!)}>{t("Edit setup")}</Button>}
            {r.setting.enabled && <Button size="sm" disabled={busy} onClick={() => setPlan({ action: "disable", row: r })}>{t("Disable")}</Button>}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPlan({ action: "forget", row: r })}>{t("Remove setup")}</Button>
          </div>
          {r.setting.auto_approve.length > 0 && <p className="small warn-text">{t("Named exceptions")}{" · "}{r.setting.auto_approve.join(", ")}</p>}
          {!!r.setting.extra_args.length && <p className="small warn-text">{t("{n} extra arguments. Check their effect before use.", { n: r.setting.extra_args.length })}</p>}
          {!!Object.keys(r.setting.env).length && <p className="small">{t("Environment names")}{" · "}{Object.keys(r.setting.env).join(", ")}</p>}
          {!!r.setting.dirs.length && <p className="small">{t("Folders")}{" · "}{r.setting.dirs.join(", ")}</p>}
          {r.setting.file && !r.problems.length && <p className="small">{t("File")}{" · "}{r.setting.file}</p>}
          {r.missing && <p className="small warn-text">{t("Missing runtime")}{" · "}{r.missing}</p>}
          {[...r.problems, ...r.warnings].map((w,i) => <p className="small warn-text" key={i}>{w}</p>)}
        </section>)}
      </div>
    </details>
    {plan && <ReviewChange {...props} plan={plan} close={() => setPlan(null)} />}
  </div>;
}
