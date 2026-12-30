import { useState } from "react";
import type { McpTestReport, ToolApproval } from "../../lib/api";
import { Badge, Notice } from "../ui";
import { msg, t } from "../../lib/i18n";

const policy: Record<ToolApproval, string> = {
  ask: msg("Asks first"), named_exception: msg("Named exception"), local_read: msg("Automatic local read"),
};

export function ToolInventory({ report, exceptions }: { report: McpTestReport; exceptions: string[] }) {
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const stale = exceptions.filter(name => !report.tools.some(item => item.name === name));
  const rows = report.tools.map((tool,i) => ({ tool, approval: report.approval[i] }));
  const matches = rows.filter(({ tool, approval }) => {
    const flags = tool.hints.destructive || tool.hints.open_world;
    return (!filter || (filter === "flags" ? flags : approval === filter))
      && [tool.name, tool.description, tool.title].some(v => v?.toLowerCase().includes(query.trim().toLowerCase()));
  });
  return <div className="stack tool-review">
    <p className="small">{t("With local models, {n} ask first and {n2} can run automatically. Off-device models always ask. Capabilities and input descriptions come from this server.", { n: rows.filter(item => item.approval === "ask").length, n2: rows.filter(item => item.approval !== "ask").length })}</p>
    {stale.length > 0 && <Notice tone="warn">{t("Saved exceptions absent from this listing")}{" · "}{t("{stale}. They could apply if these names return.", { stale: stale.join(", ") })}</Notice>}
    <div className="row">
      <input aria-label={t("Find listed tools")} placeholder={t("Search names and descriptions")} value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label={t("Approval policy")} value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">{t("All tools")}</option>
        {Object.entries(policy).map(([id,label]) => <option key={id} value={id}>{t(label)}</option>)}
        <option value="flags">{t("Destructive or external")}</option>
      </select>
    </div>
    {!matches.length && <p>{t("No matching tools.")}</p>}
    <ul className="tool-list" aria-label={t("Tools")}>
      {matches.map(({ tool: item, approval }, i) => <li key={i}>
        <code className="mono">{item.name}</code>{" "}
        <Badge tone={approval === "named_exception" ? "warn" : "neutral"}>{t(policy[approval])}</Badge>{" "}
        {item.hints.read_only && <Badge tone="neutral">{t("Reports read-only")}</Badge>}{" "}
        {item.hints.destructive && <Badge tone="bad">{t("Destructive")}</Badge>}{" "}
        {item.hints.open_world && <Badge tone="warn">{t("External access")}</Badge>}
        {item.description && <span className="muted"> {item.description.split("\n")[0].slice(0, 160)}</span>}
        <details>
          <summary>{t("Inputs for {name}", { name: item.name })}</summary>
          <pre className="console">{JSON.stringify(item.input_schema, null, 2)}</pre>
        </details>
      </li>)}
    </ul>
  </div>;
}
