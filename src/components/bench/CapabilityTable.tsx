// The measured engine capability table: schema held, parallel gain, thinking-off honoured.
import { useEffect, useState } from "react";
import { benchApi, ENGINE_NAMES } from "../../lib/api";
import type { CapabilityReport, ProbeRequest } from "../../lib/api";
import { errorText, tps } from "../../lib/format";
import { Badge, Button, CardHeader, Icon, Notice, TableWrap } from "../ui";

export default function CapabilityTable({ probe, running, onStart, refreshKey }: {
  /** What "Probe" will measure (the engine and model chosen above), or null when none is. */
  probe: ProbeRequest | null;
  running: boolean;
  /** Called with the job id once a probe starts. */
  onStart: (job: number) => void;
  /** Change it to reload the table (after a probe finishes). */
  refreshKey: number;
}) {
  const [rows, setRows] = useState<CapabilityReport[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    benchApi.capabilitiesList().then((r) => !cancelled && setRows(r)).catch((e) => !cancelled && setError(errorText(e)));
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const start = async () => {
    if (!probe) return;
    setError(null);
    try {
      onStart(await benchApi.capabilityProbe(probe));
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <section className="card capabilities" aria-label="Engine capabilities">
      <CardHeader
        title="Engine capabilities (measured)"
        icon={<span className="stat-icon"><Icon name="gauge" size={15} /></span>}
        actions={<Button size="sm" icon="activity" onClick={start} disabled={!probe || running}>Probe the selected engine</Button>}
      />
      <p className="small muted" style={{ marginBottom: 12 }}>Three checks with thinking off, about half a minute: JSON schema held, four requests at once against one, thinking switch honoured.</p>
      {error && <Notice tone="error">{error}</Notice>}
      {rows.length === 0 ? (
        <p className="small subtle">No engine probed yet.</p>
      ) : (
        <TableWrap>
        <table>
          <thead>
            <tr><th>Engine</th><th>Model</th><th>JSON schema</th><th className="num">Parallel gain (4 vs 1)</th><th>Thinking off</th><th>Measured</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.engine}-${r.model}`} title={r.notes.join("\n")}>
                <td>{r.engine ? ENGINE_NAMES[r.engine] : "unknown"}{r.engine_version ? ` ${r.engine_version}` : ""}</td>
                <td className="mono">{r.model}</td>
                <td>
                  <Badge tone={r.schema.enforced ? "ok" : "bad"} dot>{r.schema.enforced ? "enforced" : "not enforced"}</Badge>{" "}
                  <span className="muted">{r.schema.fits}/{r.schema.attempts} fit</span>
                </td>
                <td className="num fig">
                  {r.parallel.gain.toFixed(2)}x <span className="muted">({tps(r.parallel.single_tps)} to {tps(r.parallel.four_tps)} tok/s)</span>
                </td>
                <td>
                  <Badge tone={r.thinking.honoured ? "ok" : "bad"} dot>{r.thinking.honoured ? "honoured" : "ignored"}</Badge>
                </td>
                <td className="num fig subtle">{r.created_at.slice(0, 10)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </TableWrap>
      )}
    </section>
  );
}
