import { useState } from "react";
import { ENGINE_NAMES, type EngineStatus } from "../../lib/api";
import { dateTime } from "../../lib/format";
import { modelIntent } from "../../lib/nav";
import { Badge, Button, Card, Section } from "../ui";
import type { LocalContext, Open } from "./local";
import { identifiable, latestLocal, modelText, type SavedRun } from "./view";
import "./dashboard.css";

const needsReview = (r: SavedRun) => r.validity !== "valid" || r.errors > 0 || r.thinkingIssue;
const filters = {
  "Needs review": needsReview,
  "Noisy or invalid": (r: SavedRun) => r.validity !== "valid",
  "Scenario errors": (r: SavedRun) => r.errors > 0,
  "Thinking issues": (r: SavedRun) => r.thinkingIssue,
  "Missing slot settings": (r: SavedRun) => r.slots === "unknown",
  "All runs": () => true,
};

type Props = { history: LocalContext["history"]; hidden: boolean; open: Open };

function RunContext({ row, hidden }: { row: SavedRun; hidden: boolean }) {
  const valid = row.validity === "valid" || row.validity === "noisy" || row.validity === "invalid";
  return (
    <div className="dash-context small">
      <Badge tone={row.validity === "valid" ? "ok" : row.validity === "invalid" ? "bad" : "warn"}>{valid ? row.validity : "unknown"}</Badge>
      {!hidden && <span>{row.suite} · {Number.isFinite(row.time) ? dateTime(new Date(row.time).toISOString()) : "Date unknown"}</span>}
      <span>Thinking {row.requested} requested · {row.observed} observed</span>
      <span>Slots {row.slots}</span>
      {row.thinkingIssue && <Badge tone="warn">Check thinking</Badge>}
      {row.errors > 0 && <Badge tone="warn">{row.errors} scenario {row.errors === 1 ? "error" : "errors"}</Badge>}
    </div>
  );
}

/** The loaded model is also checked by Benchmarks when taking the shortcut. */
export function Coverage({ history, hidden, open, server, id, ambiguous, unavailable }: Props & {
  server: EngineStatus | null; id: string; ambiguous: boolean; unavailable: boolean;
}) {
  if (!server) return <span className="small muted">Local benchmark target unconfirmed</span>;
  const last = !ambiguous && history.ready && latestLocal(server, id, history.rows ?? []);
  const changed = last && last.version && server.version && last.version !== server.version;
  return (
    <>
      <div className="dash-context small">
        {last ? (
          <>
            <span>Latest match</span>
            <RunContext row={last} hidden={hidden} />
            {changed && <Badge tone="warn">Build differs{hidden ? "" : " · " + last.version + " to " + server.version}</Badge>}
          </>
        ) : ambiguous ? <span>Several servers share this port. No history linked.</span> : !identifiable(server, id) ? <span>Model ID cannot identify a saved run</span> : history.ready ? <span>No matching local run</span> : <span>History {history.loading ? "loading" : "unavailable"}</span>}
      </div>
      {open && (
        <div className="row">
          {last && <Button size="sm" onClick={() => open("benchmarks", "result:" + last.id)}>Review latest</Button>}
          <Button size="sm" disabled={unavailable} onClick={() => open("benchmarks", modelIntent({ engine_url: server.base_url, model: id }))}>
            Prepare benchmark
          </Button>
        </div>
      )}
    </>
  );
}

export default function RunReview({ history, hidden, open }: Props) {
  const [filter, setFilter] = useState<keyof typeof filters>("Needs review");
  const [limit, setLimit] = useState(5);
  const rows = history.rows ?? [];
  const selected = rows.filter(filters[filter]);
  return (
    <Section title="Saved run review" hint={history.rows && (selected.length + " of " + rows.length)}
      actions={open && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => open("benchmarks")}>Open Benchmarks</Button>}>
      <Card as="article" aria-label="Saved run review">
        {!rows.length ? <span className="muted">{history.ready ? "No saved benchmarks yet." : history.failed ? "History unavailable." : "Reading history…"}</span> : (
          <div className="stack">
            <div className="dash-context">
              <select className="dash-filter" aria-label="Review filter" value={filter}
                onChange={(e) => { setFilter(e.target.value as keyof typeof filters); setLimit(5); }}>
                {(Object.keys(filters) as (keyof typeof filters)[]).map((k) => (
                  <option key={k} value={k}>{k} ({rows.filter(filters[k]).length})</option>
                ))}
              </select>
              <span className="small muted">Newest first. Review flags indicate reliability, errors or unexpected thinking.</span>
            </div>
            {!selected.length && <span className="small muted">No saved runs match this filter.</span>}
            {selected.slice(0, limit).map((row, i) => (
              <div key={i} className="dash-entry">
                <div>
                  <strong>{hidden ? "Run " + (i + 1) : modelText(row.model)}</strong> · {ENGINE_NAMES[row.engine] ?? "Unknown engine"}
                  <RunContext row={row} hidden={hidden} />
                </div>
                {open && <Button size="sm" disabled={!history.ready} onClick={() => open("benchmarks", "result:" + row.id)}>Open report</Button>}
              </div>
            ))}
            {selected.length > limit && <div><Button size="sm" onClick={() => setLimit(limit + 10)}>Show more runs</Button></div>}
          </div>
        )}
      </Card>
    </Section>
  );
}
