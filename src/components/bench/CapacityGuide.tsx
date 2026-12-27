import { useState } from "react";
import { api, type AgentCapacity, type BenchResult, type CapacityLimits } from "../../lib/api";
import { dateTime, errorText } from "../../lib/format";
import { Button, TableWrap } from "../ui";
import "./capacity.css";

interface Props {
  selected: BenchResult[];
  onOpen: (id: string) => void;
}

export default function CapacityGuide({ selected, onOpen }: Props) {
  if (!selected.some((r) => r.run_type === "multi-agent")) return null;
  if (selected.some((r) => r.run_type !== "multi-agent") || selected.length > 20) {
    return <p className="small subtle">For an agent capacity check, select only multi-agent runs, up to 20.</p>;
  }
  // A late response belongs to the previous selection, never the new one.
  return <Planner key={JSON.stringify(selected.map((r) => r.id))} selected={selected} onOpen={onOpen} />;
}

const fields = [
  ["p95_s", "Turn p95 under (s)"],
  ["wall_s", "Max finish time (s)"],
  ["fairness", "Max fairness ratio"],
  ["min_tps", "Minimum total tok/s"],
] as const;

function Planner({ selected, onOpen }: Props) {
  const [form, setForm] = useState({ p95_s: "10", wall_s: "", fairness: "", min_tps: "" });
  const [result, setResult] = useState<AgentCapacity>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const ids = selected.map((r) => r.id);
  async function check() {
    const limits: CapacityLimits = {
      p95_s: Number(form.p95_s),
      wall_s: form.wall_s ? Number(form.wall_s) : null,
      fairness: form.fairness ? Number(form.fairness) : null,
      min_tps: form.min_tps ? Number(form.min_tps) : null,
    };
    setError("");
    setSaved("");
    setResult(undefined);
    setBusy(true);
    try {
      setResult(await api.agentCapacity(ids, limits));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!result) return;
    setError("");
    setSaved("");
    setBusy(true);
    try {
      const path = await api.exportSave(
        "anvil-agent-capacity.json",
        new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
      );
      if (path) setSaved("Evidence saved.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="capacity-guide">
      <summary>How many coding agents?</summary>
      <p className="small">
        Check the highest tested count that met your limits on every run with no errors or timeouts. Select at least three valid runs with
        the same model, machine, script and settings.
      </p>
      <p className="small subtle">
        Turn p95 is the time by which 95% of successful turns finish. Fairness compares the slowest agent’s finish time with the fastest. A
        ratio of 1 means they finished together.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        {fields.map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              type="number"
              step="any"
              min={key === "fairness" ? 1 : 0.000001}
              required={key === "p95_s"}
              disabled={busy}
              placeholder="Optional"
              value={form[key]}
              onChange={(e) => {
                setForm({ ...form, [key]: e.target.value });
                setResult(undefined);
                setSaved("");
                setError("");
              }}
            />
          </label>
        ))}
        <Button size="sm" type="submit" disabled={busy}>
          Check limits
        </Button>
      </form>
      <div role="status" className="small">
        {busy ? "Working…" : saved || `${ids.length} selected. Uses saved turns only.`}
      </div>
      {error && <p role="alert">{error}</p>}
      {result && (
        <section aria-label="Agent capacity" className="capacity-results">
          <strong role="status">
            {result.reasons.length
              ? "Review only"
              : result.highest == null
                ? "No tested count met every limit"
                : `${result.highest} ${result.highest === 1 ? "agent" : "agents"} met every limit`}
          </strong>
          {result.reasons.map((reason) => (
            <div className="small" key={reason}>
              {reason}
            </div>
          ))}
          <div className="small subtle">
            Thinking {result.thinking} · {result.slots ?? "unknown"} slots · {result.turns} turns per agent. Untested counts remain unknown.
          </div>
          {result.levels.map((l) => {
            const missed = l.trials.filter((t) => t.misses.length).length;
            return (
              <details key={l.agents}>
                <summary>
                  {l.agents} {l.agents === 1 ? "agent" : "agents"} · {l.clears ? "met limits" : missed ? `${missed} missed` : "review only"}
                </summary>
                <TableWrap>
                  <table>
                    <thead>
                      <tr>
                        <th>Saved run</th>
                        <th>p95 (s)</th>
                        <th>Finish (s)</th>
                        <th>Fairness</th>
                        <th>Total tok/s</th>
                        <th>Issues</th>
                      </tr>
                    </thead>
                    <tbody>
                      {l.trials.map((t) => {
                        const run = selected[t.run - 1];
                        return (
                          <tr key={t.run}>
                            <td>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`Open run ${t.run} at ${l.agents} agents`}
                                onClick={() => onOpen(run.id)}
                              >
                                #{t.run} · {dateTime(run.created_at)}
                              </Button>
                            </td>
                            <td>{t.p95_s?.toFixed(2) ?? "n/a"}</td>
                            <td>{t.wall_s.toFixed(2)}</td>
                            <td>{t.fairness?.toFixed(2) ?? "n/a"}</td>
                            <td>
                              {t.tps.toFixed(1)}
                              {t.estimated_tps ? " (est.)" : ""}
                            </td>
                            <td>
                              {t.misses.join(", ") || "None"}
                              {(t.errors > 0 || t.timeouts > 0) && (
                                <div>
                                  {t.errors} errors, {t.timeouts} timeouts
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </TableWrap>
              </details>
            );
          })}
          <div className="row">
            <Button size="sm" onClick={() => void save()} disabled={busy}>
              Save evidence
            </Button>
            <span className="small subtle">JSON includes limits and measurements. Run numbers replace private names and IDs.</span>
          </div>
        </section>
      )}
    </details>
  );
}
