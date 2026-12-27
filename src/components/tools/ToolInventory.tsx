import { useState } from "react";
import type { McpTestReport, ToolApproval } from "../../lib/api";
import { Badge, Notice } from "../ui";

const policy: Record<ToolApproval, string> = {
  ask: "Asks first", named_exception: "Named exception", local_read: "Automatic local read",
};

export function ToolInventory({ report, exceptions }: { report: McpTestReport; exceptions: string[] }) {
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const stale = exceptions.filter(name => !report.tools.some(t => t.name === name));
  const rows = report.tools.map((tool,i) => ({ tool, approval: report.approval[i] }));
  const matches = rows.filter(({ tool, approval }) => {
    const flags = tool.hints.destructive || tool.hints.open_world;
    return (!filter || (filter === "flags" ? flags : approval === filter))
      && [tool.name, tool.description, tool.title].some(v => v?.toLowerCase().includes(query.trim().toLowerCase()));
  });
  return <div className="stack tool-review">
    <p className="small">With local models, {rows.filter(t => t.approval === "ask").length} ask first and {rows.filter(t => t.approval !== "ask").length} can run automatically. Off-device models always ask. Capabilities and input descriptions come from this server.</p>
    {stale.length > 0 && <Notice tone="warn">Saved exceptions absent from this listing · {stale.join(", ")}. They could apply if these names return.</Notice>}
    <div className="row">
      <input aria-label="Find listed tools" placeholder="Search names and descriptions" value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label="Approval policy" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">All tools</option>
        {Object.entries(policy).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
        <option value="flags">Destructive or external</option>
      </select>
    </div>
    {!matches.length && <p>No matching tools.</p>}
    <ul className="tool-list" aria-label="Tools">
      {matches.map(({ tool: t, approval }, i) => <li key={i}>
        <code className="mono">{t.name}</code>{" "}
        <Badge tone={approval === "named_exception" ? "warn" : "neutral"}>{policy[approval]}</Badge>{" "}
        {t.hints.read_only && <Badge tone="neutral">Reports read-only</Badge>}{" "}
        {t.hints.destructive && <Badge tone="bad">Destructive</Badge>}{" "}
        {t.hints.open_world && <Badge tone="warn">External access</Badge>}
        {t.description && <span className="muted"> {t.description.split("\n")[0].slice(0, 160)}</span>}
        <details>
          <summary>Inputs for {t.name}</summary>
          <pre className="console">{JSON.stringify(t.input_schema, null, 2)}</pre>
        </details>
      </li>)}
    </ul>
  </div>;
}
