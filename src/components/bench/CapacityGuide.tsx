import { useState } from "react";
import { api, type AgentCapacity, type BenchResult, type CapacityLimits } from "../../lib/api";
import { dateTime, errorText } from "../../lib/format";
import { Button, TableWrap } from "../ui";
import "./capacity.css";
import { msg, t } from "../../lib/i18n";

interface Props {
  selected: BenchResult[];
  onOpen: (id: string) => void;
}

export default function CapacityGuide({ selected, onOpen }: Props) {
  if (!selected.some((r) => r.run_type === "multi-agent")) return null;
  if (selected.some((r) => r.run_type !== "multi-agent") || selected.length > 20) {
    return <p className="small subtle">{t("For an agent capacity check, select only multi-agent runs, up to 20.")}</p>;
  }
  // A late response belongs to the previous selection, never the new one.
  return <Planner key={JSON.stringify(selected.map((r) => r.id))} selected={selected} onOpen={onOpen} />;
}

const fields = [
  ["p95_s", msg("Turn p95 under (s)")],
  ["wall_s", msg("Max finish time (s)")],
  ["fairness", msg("Max fairness ratio")],
  ["min_tps", msg("Minimum total tok/s")],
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
      if (path) setSaved(t("Evidence saved."));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="capacity-guide">
      <summary>{t("How many coding agents?")}</summary>
      <p className="small">
        {t("Check the highest tested count that met your limits on every run with no errors or timeouts. Select at least three valid runs with the same model, machine, script and settings.")}
      </p>
      <p className="small subtle">
        {t("Turn p95 is the time by which 95% of successful turns finish. Fairness compares the slowest agent’s finish time with the fastest. A ratio of 1 means they finished together.")}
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
              placeholder={t("Optional")}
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
          {t("Check limits")}
        </Button>
      </form>
      <div role="status" className="small">
        {busy ? t("Working…") : saved || t("{n} selected. Uses saved turns only.", { n: ids.length })}
      </div>
      {error && <p role="alert">{error}</p>}
      {result && (
        <section aria-label={t("Agent capacity")} className="capacity-results">
          <strong role="status">
            {result.reasons.length
              ? t("Review only")
              : result.highest == null
                ? t("No tested count met every limit")
                : result.highest === 1 ? t("{highest} agent met every limit", { highest: result.highest }) : t("{highest} agents met every limit", { highest: result.highest })}
          </strong>
          {result.reasons.map((reason) => (
            <div className="small" key={reason}>
              {reason}
            </div>
          ))}
          <div className="small subtle">
            {t("Thinking {thinking}", { thinking: t(result.thinking) })}
            {" · "}
            {t("{slots} slots", { slots: result.slots ?? t("unknown") })}
            {" · "}
            {t("{turns} turns per agent. Untested counts remain unknown.", { turns: result.turns })}
          </div>
          {result.levels.map((l) => {
            const missed = l.trials.filter((item) => item.misses.length).length;
            return (
              <details key={l.agents}>
                <summary>
                  {l.agents === 1 ? t("{agents} agent", { agents: l.agents }) : t("{agents} agents", { agents: l.agents })}
                  {" · "}
                  {l.clears ? t("met limits") : missed ? t("{missed} missed", { missed }) : t("review only")}
                </summary>
                <TableWrap>
                  <table>
                    <thead>
                      <tr>
                        <th>{t("Saved run")}</th>
                        <th>{t("p95 (s)")}</th>
                        <th>{t("Finish (s)")}</th>
                        <th>{t("Fairness")}</th>
                        <th>{t("Total tok/s")}</th>
                        <th>{t("Issues")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {l.trials.map((item) => {
                        const run = selected[item.run - 1];
                        return (
                          <tr key={item.run}>
                            <td>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={t("Open run {run} at {agents} agents", { run: item.run, agents: l.agents })}
                                onClick={() => onOpen(run.id)}
                              >
                                #{item.run} · {dateTime(run.created_at)}
                              </Button>
                            </td>
                            <td>{item.p95_s?.toFixed(2) ?? "n/a"}</td>
                            <td>{item.wall_s.toFixed(2)}</td>
                            <td>{item.fairness?.toFixed(2) ?? "n/a"}</td>
                            <td>
                              {item.estimated_tps ? t("{tps} (est.)", { tps: item.tps.toFixed(1) }) : item.tps.toFixed(1)}
                            </td>
                            <td>
                              {item.misses.join(", ") || t("None")}
                              {(item.errors > 0 || item.timeouts > 0) && (
                                <div>
                                  {t("{errors} errors, {timeouts} timeouts", { errors: item.errors, timeouts: item.timeouts })}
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
              {t("Save evidence")}
            </Button>
            <span className="small subtle">{t("JSON includes limits and measurements. Run numbers replace private names and IDs.")}</span>
          </div>
        </section>
      )}
    </details>
  );
}
