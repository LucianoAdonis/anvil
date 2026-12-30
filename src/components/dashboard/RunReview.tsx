import { useState } from "react";
import { ENGINE_NAMES, type EngineStatus } from "../../lib/api";
import { dateTime } from "../../lib/format";
import { modelIntent } from "../../lib/nav";
import { Badge, Button, Card, Section } from "../ui";
import type { LocalContext, Open } from "./local";
import { identifiable, latestLocal, modelText, type SavedRun } from "./view";
import "./dashboard.css";
import { msg, t } from "../../lib/i18n";

/** The view keeps slots as text ("4 reported"); say it in the app's language. */
const slotsShown = (slots: string) => {
  const m = /^(\d+) (reported|configured)$/.exec(slots);
  if (m) return m[2] === "reported" ? t("{n} reported", { n: m[1] }) : t("{n} configured", { n: m[1] });
  return slots === "auto configured" ? t("auto configured") : t("unknown");
};

const needsReview = (r: SavedRun) => r.validity !== "valid" || r.errors > 0 || r.thinkingIssue;
const filters = {
  [msg("Needs review")]: needsReview,
  [msg("Noisy or invalid")]: (r: SavedRun) => r.validity !== "valid",
  [msg("Scenario errors")]: (r: SavedRun) => r.errors > 0,
  [msg("Thinking issues")]: (r: SavedRun) => r.thinkingIssue,
  [msg("Missing slot settings")]: (r: SavedRun) => r.slots === "unknown",
  [msg("All runs")]: () => true,
};

type Props = { history: LocalContext["history"]; hidden: boolean; open: Open };

function RunContext({ row, hidden }: { row: SavedRun; hidden: boolean }) {
  const valid = row.validity === "valid" || row.validity === "noisy" || row.validity === "invalid";
  return (
    <div className="dash-context small">
      <Badge tone={row.validity === "valid" ? "ok" : row.validity === "invalid" ? "bad" : "warn"}>{valid ? t(row.validity) : t("unknown")}</Badge>
      {!hidden && <span>{row.suite} · {Number.isFinite(row.time) ? dateTime(new Date(row.time).toISOString()) : t("Date unknown")}</span>}
      <span>{t("Thinking {requested} requested", { requested: t(row.requested) })}{" · "}{t("{observed} observed", { observed: t(row.observed) })}</span>
      <span>{t("Slots {slots}", { slots: slotsShown(row.slots) })}</span>
      {row.thinkingIssue && <Badge tone="warn">{t("Check thinking")}</Badge>}
      {row.errors > 0 && <Badge tone="warn">{row.errors === 1 ? t("{errors} scenario error", { errors: row.errors }) : t("{errors} scenario errors", { errors: row.errors })}</Badge>}
    </div>
  );
}

/** The loaded model is also checked by Benchmarks when taking the shortcut. */
export function Coverage({ history, hidden, open, server, id, ambiguous, unavailable }: Props & {
  server: EngineStatus | null; id: string; ambiguous: boolean; unavailable: boolean;
}) {
  if (!server) return <span className="small muted">{t("Local benchmark target unconfirmed")}</span>;
  const last = !ambiguous && history.ready && latestLocal(server, id, history.rows ?? []);
  const changed = last && last.version && server.version && last.version !== server.version;
  return (
    <>
      <div className="dash-context small">
        {last ? (
          <>
            <span>{t("Latest match")}</span>
            <RunContext row={last} hidden={hidden} />
            {changed && <Badge tone="warn">{t("Build differs")}{hidden ? "" : ` · ${t("{version} to {version2}", { version: last.version ?? "", version2: server.version ?? "" })}`}</Badge>}
          </>
        ) : ambiguous ? <span>{t("Several servers share this port. No history linked.")}</span> : !identifiable(server, id) ? <span>{t("Model ID cannot identify a saved run")}</span> : history.ready ? <span>{t("No matching local run")}</span> : <span>{history.loading ? t("History loading") : t("History unavailable")}</span>}
      </div>
      {open && (
        <div className="row">
          {last && <Button size="sm" onClick={() => open("benchmarks", "result:" + last.id)}>{t("Review latest")}</Button>}
          <Button size="sm" disabled={unavailable} onClick={() => open("benchmarks", modelIntent({ engine_url: server.base_url, model: id }))}>
            {t("Prepare benchmark")}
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
    <Section title={t("Saved run review")} hint={history.rows && (t("{n} of {n2}", { n: selected.length, n2: rows.length }))}
      actions={open && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => open("benchmarks")}>{t("Open Benchmarks")}</Button>}>
      <Card as="article" aria-label={t("Saved run review")}>
        {!rows.length ? <span className="muted">{history.ready ? t("No saved benchmarks yet.") : history.failed ? t("History unavailable.") : t("Reading history…")}</span> : (
          <div className="stack">
            <div className="dash-context">
              <select className="dash-filter" aria-label={t("Review filter")} value={filter}
                onChange={(e) => { setFilter(e.target.value as keyof typeof filters); setLimit(5); }}>
                {(Object.keys(filters) as (keyof typeof filters)[]).map((k) => (
                  <option key={k} value={k}>{t(k)} ({rows.filter(filters[k]).length})</option>
                ))}
              </select>
              <span className="small muted">{t("Newest first. Review flags indicate reliability, errors or unexpected thinking.")}</span>
            </div>
            {!selected.length && <span className="small muted">{t("No saved runs match this filter.")}</span>}
            {selected.slice(0, limit).map((row, i) => (
              <div key={i} className="dash-entry">
                <div>
                  <strong>{hidden ? t("Run {i}", { i: i + 1 }) : modelText(row.model)}</strong> · {ENGINE_NAMES[row.engine] ?? t("Unknown engine")}
                  <RunContext row={row} hidden={hidden} />
                </div>
                {open && <Button size="sm" disabled={!history.ready} onClick={() => open("benchmarks", "result:" + row.id)}>{t("Open report")}</Button>}
              </div>
            ))}
            {selected.length > limit && <div><Button size="sm" onClick={() => setLimit(limit + 10)}>{t("Show more runs")}</Button></div>}
          </div>
        )}
      </Card>
    </Section>
  );
}
