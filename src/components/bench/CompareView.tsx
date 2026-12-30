// Two results side by side, or a refusal when their thinking differs (requested or observed).
import { fromData } from "../../lib/fromData";
import { useEffect, useState } from "react";
import { benchApi, ENGINE_NAMES } from "../../lib/api";
import type { BenchResult, Comparison } from "../../lib/api";
import { dateTime, errorText, seconds, tps } from "../../lib/format";
import { LineChart } from "./charts";
import { ComparisonExport } from "./ComparisonExport";
import { CheckOutcomes } from "./CheckOutcomes";
import { CodeVersus } from "./CodeVersus";
import { observedLabel, pct } from "./logic";
import { Badge, TableWrap } from "../ui";
import { GpuEvidence, SetupEvidence } from "./SetupEvidence";
import { RepeatSummary, savedSetup } from "./RepeatTest";
import { t } from "../../lib/i18n";

type Pair = { a: BenchResult; b: BenchResult };

export default function CompareView({ a, b }: Pair) {
  // A new pair starts empty, including while the guard decision is in flight.
  return <ComparisonReport key={JSON.stringify([a.id, b.id])} a={a} b={b} />;
}

function ComparisonReport({ a, b }: Pair) {
  const [c, setC] = useState<Comparison | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    benchApi
      .resultCompare(a.id, b.id)
      .then((x) => !cancelled && setC(x))
      .catch((e) => !cancelled && setError(errorText(e)));
    return () => {
      cancelled = true;
    };
  }, [a.id, b.id]);

  if (error) return <div className="notice error">{error}</div>;
  if (!c) return <p className="muted">{t("Comparing...")}</p>;
  if (c.comparable && (c.a !== a.id || c.b !== b.id)) {
    return <div className="notice error" role="alert">{t("The comparison was for a different pair. Reopen these results.")}</div>;
  }

  const name = (r: BenchResult) => `${r.engine} ${r.model}`;
  const sweep = c.rows.filter((r) => !r.ended_early && /^(parallel|agents)-\d+$/.test(r.scenario));

  return (
    <section className="card compare-view" aria-label={t("Comparison")}>
      {c.repeat && c.comparable && <RepeatSummary review={c.repeat} />}
      <h3>{t("Compared runs")}</h3>
      <table aria-label={t("Compared runs")}>
        <thead><tr><th>{t("Run##noun")}</th><th>{t("Engine and model")}</th><th>{t("Thinking")}</th><th>{t("Slots")}</th></tr></thead>
        <tbody>
          {[a, b].map((r, i) => {
            const slots = savedSetup(r).slots;
            return (
              <tr key={r.id}>
                <td title={r.id}>{i === 0 ? "A" : "B"}{c.repeat && (i === 0 ? ` · ${t("Baseline")}` : ` · ${t("Repeat")}`)}<div className="cell-sub">{dateTime(r.created_at)}</div></td>
                <td>
                  {ENGINE_NAMES[r.engine] ?? r.engine} {r.engine_version}
                  <div className="cell-sub">{r.model}{r.label ? ` · ${r.label}` : ""}</div>
                </td>
                <td>{t("requested {thinking_requested}", { thinking_requested: t(r.thinking_requested || r.thinking || "default") })}<div className="cell-sub">{t("observed {r}", { r: t(observedLabel(r)) })}</div></td>
                <td>{slots?.value || t("unknown")}{slots?.assumed && <div className="cell-sub">{t("assumed")}</div>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!c.comparable ? (
        <div className="notice error" role="alert">
          <strong>{t("Not compared.")}</strong>
          <ul>{c.refused.map((r) => <li key={r}>{r}</li>)}</ul>
          {t("Run both with the same thinking setting, and check that the observed thinking matches, before reading them as an engine comparison.")}
        </div>
      ) : (
        <>
          {c.warnings.map((w) => (
            <div key={w} className="notice">{t("Warning: {w}", { w: fromData(w) })}</div>
          ))}
          <SetupEvidence a={a} b={b} repeat={!!c.repeat} />
          <GpuEvidence a={a} b={b} />
          {!c.repeat && c.quality && (
            <table>
              <thead><tr><th></th><th className="num">{t("Accuracy")}</th><th className="num">{t("Time for all questions")}</th></tr></thead>
              <tbody>
                <tr><td>A {name(a)}</td><td className="num mono">{pct(c.quality.a_accuracy)}</td><td className="num mono">{seconds(c.quality.a_total_s)}</td></tr>
                <tr><td>B {name(b)}</td><td className="num mono">{pct(c.quality.b_accuracy)}</td><td className="num mono">{seconds(c.quality.b_total_s)}</td></tr>
              </tbody>
            </table>
          )}
          {c.quality?.within_noise && <p className="muted">{t("The accuracy difference is within noise: the two 95% intervals overlap.")}</p>}
          {!c.repeat && c.code && <CodeVersus a={c.code.a} b={c.code.b} nameA={name(a)} nameB={name(b)} />}
          {c.checks?.length ? (
            <CheckOutcomes rows={c.checks} kind={a.run_type ?? "suite"} />
          ) : (a.run_type === "quality" || a.run_type === "code-check" || a.run_type === "tool-check") && (
            <p className="small muted">{t("No complete set of matching outcomes. Open the individual results to inspect the checks.")}</p>
          )}
          {c.agents.length > 0 && (
            <>
              <LineChart
                title={t("Multi-agent total tokens per second")}
                xLabel={t("agents at once")}
                yLabel={t("total tok/s")}
                categorical
                series={[
                  { name: `A ${name(a)}`, points: c.agents.map((r) => ({ x: r.agents, y: r.a_tps })) },
                  { name: `B ${name(b)}`, points: c.agents.map((r) => ({ x: r.agents, y: r.b_tps })) },
                ]}
              />
              <table>
                <thead><tr><th className="num">{t("Agents")}</th><th className="num">{t("A tok/s")}</th><th className="num">B tok/s</th><th className="num">{t("A p95")}</th><th className="num">{t("B p95")}</th><th className="num">{t("A to finish")}</th><th className="num">{t("B to finish")}</th></tr></thead>
                <tbody>
                  {c.agents.map((r) => (
                    <tr key={r.agents}>
                      <td className="num">{r.agents}</td>
                      <td className="num mono">{tps(r.a_tps)}</td>
                      <td className="num mono">{tps(r.b_tps)}</td>
                      <td className="num mono">{seconds(r.a_p95_s)}</td>
                      <td className="num mono">{seconds(r.b_p95_s)}</td>
                      <td className="num mono">{seconds(r.a_wall_s)}</td>
                      <td className="num mono">{seconds(r.b_wall_s)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {sweep.length > 1 && c.agents.length === 0 && (
            <LineChart
              title={t("Total tokens per second by requests in flight")}
              xLabel={t("requests at once")}
              yLabel={t("total tok/s")}
              categorical
              series={[
                { name: `A ${name(a)}`, points: sweep.map((r) => ({ x: r.concurrency, y: r.a_aggregate })) },
                { name: `B ${name(b)}`, points: sweep.map((r) => ({ x: r.concurrency, y: r.b_aggregate })) },
              ]}
            />
          )}
          {!c.repeat && c.rows.length > 0 && c.agents.length === 0 && (
            <TableWrap>
            <table>
              <caption className="small muted">{t("Change is measured from A to B for the indicated metric. Check the wait for the first token (TTFT) separately from writing speed (decode).")}</caption>
              <thead><tr><th>{t("Scenario")}</th><th>{t("Read for")}</th><th className="num">A</th><th className="num">B</th><th className="num">{t("Change")}</th><th className="num">{t("Decode A")}</th><th className="num">{t("Decode B")}</th><th className="num">{t("TTFT A")}</th><th className="num">{t("TTFT B")}</th></tr></thead>
              <tbody>
                {c.rows.map((r) => (
                  <tr key={r.scenario}>
                    <td>
                      {r.scenario}
                      {r.ended_early && (
                        <>
                          {" "}
                          <Badge tone="warn" title={t("One side's answers stopped under 80% of the target length: not compared as a full-length run")}>{t("ended early")}</Badge>
                        </>
                      )}
                    </td>
                    <td>{r.metric || t("decode speed")}</td>
                    <td className="num mono">{tps(r.a_primary ?? r.a_decode)}</td>
                    <td className="num mono">{tps(r.b_primary ?? r.b_decode)}</td>
                    <td className="num mono">{r.change_pct == null ? (r.ended_early ? t("not compared") : r.within_noise ? t("within noise") : "n/a") : `${r.change_pct >= 0 ? "+" : ""}${r.change_pct.toFixed(0)}%`}</td>
                    <td className="num mono">{tps(r.a_decode)}</td>
                    <td className="num mono">{tps(r.b_decode)}</td>
                    <td className="num mono">{seconds(r.a_ttft)}</td>
                    <td className="num mono">{seconds(r.b_ttft)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </TableWrap>
          )}
          {c.private_markdown && <ComparisonExport text={c.private_markdown} />}
        </>
      )}
    </section>
  );
}
