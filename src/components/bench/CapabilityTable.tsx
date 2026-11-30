// The measured engine capability table: schema held, parallel gain, thinking-off honoured.
import { useEffect, useState } from "react";
import { benchApi, ENGINE_NAMES } from "../../lib/api";
import type { CapabilityReport, ProbeRequest } from "../../lib/api";
import { errorText, tps } from "../../lib/format";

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
      <h3>Engine capabilities (measured)</h3>
      <div className="toolbar">
        <button onClick={start} disabled={!probe || running}>Probe the selected engine</button>
        <span className="muted">Three checks with thinking off, about half a minute: JSON schema held, four requests at once against one, thinking switch honoured.</span>
      </div>
      {error && <div className="notice error">{error}</div>}
      {rows.length === 0 ? (
        <p className="muted">No engine probed yet.</p>
      ) : (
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
                  <span className={`pill ${r.schema.enforced ? "ok" : "bad"}`}>{r.schema.enforced ? "enforced" : "not enforced"}</span>{" "}
                  <span className="muted">{r.schema.fits}/{r.schema.attempts} fit</span>
                </td>
                <td className="num mono">
                  {r.parallel.gain.toFixed(2)}x <span className="muted">({tps(r.parallel.single_tps)} to {tps(r.parallel.four_tps)} tok/s)</span>
                </td>
                <td>
                  <span className={`pill ${r.thinking.honoured ? "ok" : "bad"}`}>{r.thinking.honoured ? "honoured" : "ignored"}</span>
                </td>
                <td className="muted">{r.created_at.slice(0, 10)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
