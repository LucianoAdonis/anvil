// "Running now" on the Engines page: one compact row per server that answers, Anvil's own runs
// first (engine, build, port, PID, model, context, slots, uptime; Stop, Restart, Logs).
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
    return <EmptyState icon="engine" title="Nothing is running" compact>No engine answers on a local port.</EmptyState>;
  }
  return (
    <TableWrap>
      <table className="running-now" aria-label="Running engines">
        <thead>
          <tr>
            <th>Engine</th>
            <th>Build</th>
            <th>Port</th>
            <th className="num">PID</th>
            <th>Model</th>
            <th className="num">Context</th>
            <th className="num">Slots</th>
            <th>Uptime</th>
            <th><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const meta = engineMeta(r.kind);
            const name = ENGINE_NAMES[r.kind];
            const busy = busyKey === r.key;
            return (
              <tr key={r.key} aria-label={`${name} on ${r.port ? `:${r.port}` : r.baseUrl}`}>
                <td>
                  <div className="cell-flex">
                    <EngineIcon monogram={meta.monogram} color={meta.color} size={24} kind={r.kind} name={name} />
                    <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                      <span className="cell-main">{name}</span>
                      {r.state === "starting" ? <Badge tone="warn" dot>starting</Badge> : !r.mine && <span className="small subtle truncate" title="Started outside Anvil">started outside Anvil</span>}
                      {r.note && <span className="small muted">{r.note}</span>}
                    </div>
                  </div>
                </td>
                <td className="mono">{r.version ?? <span className="subtle">unknown</span>}</td>
                <td className="mono" title={r.baseUrl}>{r.port ? `:${r.port}` : r.baseUrl}</td>
                <td className="num mono">{r.pid ?? <span className="subtle">n/a</span>}</td>
                <td>
                  <div className="stack" style={{ gap: 6 }}>
                    {r.models.length === 0 && <span className="muted">{r.state === "starting" ? "loading" : "none"}</span>}
                    {r.models.map((m) => (
                      <div key={m.id} className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                        <Chip accent title={m.id}>{modelName(m.id)}</Chip>
                        {m.remote ? <Badge tone="warn">Remote</Badge> : <Button size="sm" variant="ghost" icon="plus" aria-label={`Create profile for ${m.id}`} title="Create a profile from this model" onClick={() => onCreateProfile(r, m)} />}
                        {!m.remote && onOptimize && (canOptimize?.(r.kind) ?? true) && (
                          <Button size="sm" variant="ghost" icon="zap" aria-label={`Optimize ${m.id}`} title="Open Optimize with this engine and model" onClick={() => onOptimize(r, m)} />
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
                      <Button size="sm" variant="danger" icon="stop" disabled={busyKey !== null} loading={busy} onClick={() => onStop(r)} aria-label={`Stop ${name} on :${r.port ?? "?"}`}>Stop</Button>
                      {r.canRestart && (
                        <Button size="sm" icon="refresh" disabled={busyKey !== null} onClick={() => onRestart(r)} aria-label={`Restart ${name} on :${r.port ?? "?"}`}>Restart</Button>
                      )}
                      <Button size="sm" variant="ghost" icon="terminal" onClick={() => onLogs(r)} aria-label={`Logs of ${name} on :${r.port ?? "?"}`}>Logs</Button>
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
