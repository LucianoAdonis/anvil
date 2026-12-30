// "Running now" on the Engines page: one compact row per server that answers, Anvil's own runs
// first (engine, build, port, PID, model, context, slots, uptime; Stop, Restart, Logs).
import { t } from "../../lib/i18n";
import { num as fmtNum } from "../../lib/format";
import { tokensText } from "../bench/context";
import { ENGINE_NAMES, type EngineKind } from "../../lib/api";
import { modelName } from "../../lib/format";
import { checkedAgo, useClock } from "../../lib/engineStatus";
import EngineIcon from "../EngineIcon";
import { engineMeta } from "../engineMeta";
import { Badge, Button, Chip, EmptyState, TableWrap } from "../ui";
import { uptime, type RunningRow } from "./running";

/** "Checked 3 s ago" for the shared engine state, ticking on the shared clock. */
export function CheckedAgo({ updatedAt }: { updatedAt: number | null }) {
  const now = useClock(updatedAt != null);
  return <>{checkedAgo(updatedAt, now)}</>;
}

function Uptime({ startedAt }: { startedAt: string | null }) {
  const now = useClock(startedAt != null);
  return <>{uptime(startedAt, now) ?? <span className="subtle">n/a</span>}</>;
}

function num(n: number | null | undefined): string | null {
  return n == null ? null : fmtNum(n);
}

export default function RunningNow({ rows, busyKey, onStop, onRestart, onLogs, onCreateProfile, onOptimize, canOptimize }: {
  rows: RunningRow[];
  /** The run a Stop or Restart is working on. */
  busyKey: string | null;
  onStop: (row: RunningRow) => void;
  onRestart: (row: RunningRow) => void;
  onLogs: (row: RunningRow) => void;
  onCreateProfile: (row: RunningRow, model: { id: string; context: number | null }) => void;
  /** Engines Optimize covers; others get no Optimize button. */
  onOptimize?: (row: RunningRow, model: { id: string; context: number | null }) => void;
  canOptimize?: (kind: EngineKind) => boolean;
}) {
  if (rows.length === 0) {
    return <EmptyState icon="engine" title={t("Nothing is running")} compact>{t("No engine answers on a local port.")}</EmptyState>;
  }
  return (
    <TableWrap>
      <table className="running-now" aria-label={t("Running engines")}>
        <thead>
          <tr>
            <th>{t("Engine")}</th>
            <th>{t("Build")}</th>
            <th>{t("Port")}</th>
            <th className="num">{t("PID")}</th>
            <th>{t("Model")}</th>
            <th className="num">{t("Context")}</th>
            <th className="num">{t("Slots")}</th>
            <th>{t("Uptime")}</th>
            <th><span className="sr-only">{t("Actions")}</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const meta = engineMeta(r.kind);
            const name = ENGINE_NAMES[r.kind];
            const busy = busyKey === r.key;
            return (
              <tr key={r.key} aria-label={t("{name} on {address}", { name, address: r.port ? `:${r.port}` : r.baseUrl })}>
                <td>
                  <div className="cell-flex">
                    <EngineIcon monogram={meta.monogram} color={meta.color} size={24} kind={r.kind} name={name} />
                    <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                      <span className="cell-main">{name}</span>
                      {r.state === "starting" ? <Badge tone="warn" dot>{t("starting")}</Badge> : !r.mine && <span className="small subtle truncate" title={t("Started outside Anvil")}>{t("started outside Anvil")}</span>}
                      {r.note && <span className="small muted">{r.note}</span>}
                    </div>
                  </div>
                </td>
                <td className="mono">{r.version ?? <span className="subtle">{t("unknown")}</span>}</td>
                <td className="mono" title={r.baseUrl}>{r.port ? `:${r.port}` : r.baseUrl}</td>
                <td className="num mono">{r.pid ?? <span className="subtle">n/a</span>}</td>
                <td>
                  <div className="stack" style={{ gap: 6 }}>
                    {r.models.length === 0 && <span className="muted">{r.state === "starting" ? t("loading") : t("none")}</span>}
                    {r.models.map((m) => (
                      <div key={m.id} className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                        <Chip accent title={m.id}>{modelName(m.id)}</Chip>
                        {m.remote ? <Badge tone="warn">{t("Remote")}</Badge> : <Button size="sm" variant="ghost" icon="plus" aria-label={t("Create profile for {id}", { id: m.id })} title={t("Create a profile from this model")} onClick={() => onCreateProfile(r, m)} />}
                        {!m.remote && onOptimize && (canOptimize?.(r.kind) ?? true) && (
                          <Button size="sm" variant="ghost" icon="zap" aria-label={t("Optimize {id}", { id: m.id })} title={t("Open Optimize with this engine and model")} onClick={() => onOptimize(r, m)} />
                        )}
                      </div>
                    ))}
                  </div>
                </td>
                <td className="num fig">{r.context != null ? tokensText(r.context) : <span className="subtle">n/a</span>}</td>
                <td className="num fig">{num(r.slots) ?? <span className="subtle">n/a</span>}</td>
                <td className="num"><Uptime startedAt={r.startedAt} /></td>
                <td>
                  {r.mine && (
                    <div className="row running-actions" style={{ gap: 6, flexWrap: "nowrap", justifyContent: "flex-end" }}>
                      <Button size="sm" variant="danger" icon="stop" disabled={busyKey !== null} loading={busy} onClick={() => onStop(r)} aria-label={t("Stop {name} on :{port}", { name, port: r.port ?? "?" })}>{t("Stop")}</Button>
                      {r.canRestart && (
                        <Button size="sm" icon="refresh" disabled={busyKey !== null} onClick={() => onRestart(r)} aria-label={t("Restart {name} on :{port}", { name, port: r.port ?? "?" })}>{t("Restart")}</Button>
                      )}
                      <Button size="sm" variant="ghost" icon="terminal" onClick={() => onLogs(r)} aria-label={t("Logs of {name} on :{port}", { name, port: r.port ?? "?" })}>{t("Logs")}</Button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableWrap>
  );
}
