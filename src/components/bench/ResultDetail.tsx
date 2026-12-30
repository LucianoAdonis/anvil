// One result in detail: thinking, run-type charts (sweep, pair, quality, agents), GPU timeline.
import { FromData, fromData } from "../../lib/fromData";
import { useState } from "react";
import { ENGINE_NAMES } from "../../lib/api";
import type { BenchResult } from "../../lib/api";
import { errorText, seconds, taskTime, tps, aboutUsd } from "../../lib/format";
import { BarChart, LineChart } from "./charts";
import GpuTimeline from "./GpuTimeline";
import { PerformanceTargets } from "./PerformanceTargets";
import { CheckStudy } from "./CheckStudy";
import { ResultEvidence } from "./ResultEvidence";
import { endedEarly, findPair, observedLabel, repeatUnavailable, requestCount, gains, legacySettings, outputText, pairRows, pct, promptText, settingName, settingRows, spread, spreadTitle, sweepPoints, TOOL_VERDICT } from "./logic";
import { ForcedWarning } from "./Thinking";
import { savedSetup } from "./RepeatTest";
import { Badge, Button, Chip, Menu, Notice } from "../ui";
import { canMakeCard } from "./cardFromResult";
import { EXPORT_LABEL, exportResults, type ResultExportFormat } from "./exportResults";
import { ResultFeelLink } from "../simulator/FeelLink";
import { rich, t } from "../../lib/i18n";

function Sweep({ r }: { r: BenchResult }) {
  const pts = sweepPoints(r);
  if (pts.length === 0) return null;
  const g = gains(pts);
  return (
    <section className="card">
      <h3>{t("Parallel sweep")}</h3>
      <LineChart title={t("Total output tokens per second by requests in flight")} xLabel={t("requests at once")} yLabel={t("total tok/s")} categorical series={[{ name: r.model, points: pts }]} />
      <table>
        <thead><tr><th className="num">{t("At once")}</th><th className="num">{t("Total tok/s")}</th><th className="num">{t("Gain over 1")}</th><th className="num">{t("Per request tok/s")}</th><th className="num">{t("Output tokens")}</th></tr></thead>
        <tbody>
          {pts.map((p, i) => {
            const s = r.scenarios.find((x) => x.concurrency === p.x);
            return (
              <tr key={p.x}>
                <td className="num">{p.x}</td>
                <td className="num mono" title={spreadTitle(s?.round_tps)}>{s?.round_tps?.n ? spread(s.round_tps) : tps(p.y)}</td>
                <td className="num mono">{g[i].toFixed(2)}x</td>
                <td className="num mono" title={spreadTitle(s?.decode_tps)}>{spread(s?.decode_tps)}</td>
                <td className="num mono">{s ? outputText(s) : "n/a"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function Pair({ off, on }: { off: BenchResult; on: BenchResult }) {
  const rows = pairRows(off, on);
  return (
    <section className="card">
      <h3>{t("Thinking off and on")}</h3>
      <p className="muted">{t("What thinking costs on this engine and model. This is not an engine comparison: tok/s counts thinking tokens, so the time per request is the number to read.")}</p>
      <table>
        <thead>
          <tr><th>{t("Scenario")}</th><th className="num">{t("Decode off")}</th><th className="num">{t("Decode on")}</th><th className="num">{t("Seconds off")}</th><th className="num">{t("Seconds on")}</th><th className="num">{t("Tokens off")}</th><th className="num">{t("Tokens on")}</th><th className="num">{t("Slower")}</th></tr>
        </thead>
        <tbody>
          {rows.map((x) => (
            <tr key={x.scenario}>
              <td>{x.scenario}</td>
              <td className="num mono">{tps(x.offDecode)}</td>
              <td className="num mono">{tps(x.onDecode)}</td>
              <td className="num mono">{seconds(x.offSeconds)}</td>
              <td className="num mono">{seconds(x.onSeconds)}</td>
              <td className="num mono">{x.offTokens ?? "n/a"}</td>
              <td className="num mono">{x.onTokens ?? "n/a"}</td>
              <td className="num mono">{x.slowdown ? `${x.slowdown.toFixed(1)}x` : "n/a"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <BarChart
        title={t("Seconds per request, thinking off and on")}
        unit="s"
        rows={rows.flatMap((x) => [
          { label: t("{scenario} off", { scenario: x.scenario }), value: x.offSeconds ?? 0, tone: "ok" as const },
          { label: t("{scenario} on", { scenario: x.scenario }), value: x.onSeconds ?? 0, tone: "warn" as const },
        ])}
      />
    </section>
  );
}

function Quality({ r }: { r: BenchResult }) {
  const q = r.quality!;
  const failed = q.items.filter((i) => !i.passed);
  return (
    <section className="card quality">
      <h3>{t("Quality check")}</h3>
      <div className="row">
        <span className="big">{pct(q.accuracy)}</span>
        <span>{t("{passed} of {questions} correct", { passed: q.passed, questions: q.questions })}</span>
        {q.accuracy_high ? <span className="muted" title={t("Wilson 95% interval: with about 40 questions, one answer moves accuracy by 2.5 points")}>{t("95% interval {accuracy_low} to {accuracy_high}", { accuracy_low: pct(q.accuracy_low ?? 0), accuracy_high: pct(q.accuracy_high) })}</span> : null}
        <span className="muted">{t("{total_s} in all, {mean_latency_s} per question, {output_tps} tok/s", { total_s: seconds(q.total_s), mean_latency_s: seconds(q.mean_latency_s), output_tps: tps(q.output_tps) })}</span>
      </div>
      <p className="muted">{q.disclaimer}</p>
      <BarChart
        title={t("Accuracy by category")}
        unit="%"
        rows={Object.entries(q.by_category).map(([k, v]) => ({ label: `${k} (${v.passed}/${v.total})`, value: v.total ? (100 * v.passed) / v.total : 0 }))}
      />
      {failed.length > 0 && (
        <details>
          <summary>{t("{n} missed", { n: failed.length })}</summary>
          <ul>
            {failed.map((i) => (
              <li key={i.id}><span className="mono">{i.id}</span>: {i.problem}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function ToolCheck({ r }: { r: BenchResult }) {
  const item = r.tool_check!;
  const label = (m: string) => (m === "loadout" ? t("Loadout (needed tools only)") : t("All 40 tools in full"));
  const missed = item.items.filter((i) => !i.passed);
  return (
    <section className="card tool-check">
      <h3>{t("Tool check")}</h3>
      <div className="row">
        <span className="big">{t(TOOL_VERDICT[item.verdict] ?? item.verdict)}</span>
        <span className="muted">{t("{total_s} in all", { total_s: seconds(item.total_s) })}</span>
      </div>
      <p className="muted">{item.disclaimer}</p>
      <table>
        <thead>
          <tr><th>{t("Tools sent")}</th><th className="num">{t("Passed")}</th><th className="num">{t("Tool tokens per step")}</th><th className="num">{t("Bad calls")}</th><th className="num">{t("Calls written as text")}</th><th className="num">{t("Per task")}</th></tr>
        </thead>
        <tbody>
          {item.modes.map((m) => (
            <tr key={m.mode}>
              <td>{label(m.mode)}</td>
              <td className="num mono">{t("{passed} of {total}", { passed: m.passed, total: m.total })}</td>
              <td className="num mono">{m.tool_tokens.toLocaleString()}</td>
              <td className="num mono">{m.invalid_calls}</td>
              <td className="num mono">{m.text_tool_calls}</td>
              <td className="num mono">{seconds(m.mean_seconds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {missed.length > 0 && (
        <details>
          <summary>{t("{n} missed", { n: missed.length })}</summary>
          <ul>
            {missed.map((i) => (
              <li key={`${i.mode}-${i.task}`}>{i.mode === "loadout" ? rich("{task} (loadout): {problem}", { task: <span className="mono">{i.task}</span>, problem: i.problem }) : rich("{task} (all tools): {problem}", { task: <span className="mono">{i.task}</span>, problem: i.problem })}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}


function CodeCheck({ r }: { r: BenchResult }) {
  const c = r.code_check!;
  const wh = c.gpu_wh_per_solved;
  return (
    <section className="card code-check">
      <h3>{t("Code check")}</h3>
      <div className="row">
        <span className="big">{t("Solved {solved} of {tasks}", { solved: c.solved, tasks: c.tasks })}</span>
        <span className="muted">
          {wh != null ? c.passes > 1 ? c.cost_usd != null ? t("{median_seconds} per task, {wh} Wh per solved attempt (GPU only), {total_s} in all, {cost_usd}", { median_seconds: taskTime(c.median_seconds), wh: wh.toFixed(2), total_s: taskTime(c.total_s), cost_usd: aboutUsd(c.cost_usd) }) : t("{median_seconds} per task, {wh} Wh per solved attempt (GPU only), {total_s} in all", { median_seconds: taskTime(c.median_seconds), wh: wh.toFixed(2), total_s: taskTime(c.total_s) }) : c.cost_usd != null ? t("{median_seconds} per task, {wh} Wh per solved task (GPU only), {total_s} in all, {cost_usd}", { median_seconds: taskTime(c.median_seconds), wh: wh.toFixed(2), total_s: taskTime(c.total_s), cost_usd: aboutUsd(c.cost_usd) }) : t("{median_seconds} per task, {wh} Wh per solved task (GPU only), {total_s} in all", { median_seconds: taskTime(c.median_seconds), wh: wh.toFixed(2), total_s: taskTime(c.total_s) }) : c.cost_usd != null ? t("{median_seconds} per task, {total_s} in all, {cost_usd}", { median_seconds: taskTime(c.median_seconds), total_s: taskTime(c.total_s), cost_usd: aboutUsd(c.cost_usd) }) : t("{median_seconds} per task, {total_s} in all", { median_seconds: taskTime(c.median_seconds), total_s: taskTime(c.total_s) })}
        </span>
      </div>
      {c.passes > 1 && (
        <p>{c.sometimes === 1 ? t("Each task ran {passes} times and counts only when every run solved it. {sometimes} was solved only sometimes.", { passes: c.passes, sometimes: c.sometimes }) : t("Each task ran {passes} times and counts only when every run solved it. {sometimes} were solved only sometimes.", { passes: c.passes, sometimes: c.sometimes })}</p>
      )}
      {c.usage && (
        <p className="small muted">{t("{input_tokens} tokens in ({cached_tokens} from cache), {output_tokens} out.", { input_tokens: c.usage.input_tokens.toLocaleString("en-US"), cached_tokens: c.usage.cached_tokens.toLocaleString("en-US"), output_tokens: c.usage.output_tokens.toLocaleString("en-US") })}</p>
      )}
      <p className="muted">{c.disclaimer}</p>
      <table>
        <thead>
          <tr><th>{t("Task")}</th>{c.passes > 1 && <th className="num">{t("Run")}</th>}<th>{t("Result")}</th><th className="num">{t("Hidden tests")}</th><th className="num">{t("Steps")}</th><th className="num">{t("Failed calls")}</th><th className="num">{t("Time")}</th></tr>
        </thead>
        <tbody>
          {c.items.map((i) => (
            <tr key={`${i.task}-${i.pass}`}>
              <td>
                {i.title}
                {i.problem && <div className="cell-sub">{i.problem}</div>}
                {Object.keys(i.work ?? {}).length > 0 && (
                  <details>
                    <summary>{t("What it wrote")}</summary>
                    {Object.entries(i.work!).map(([path, text]) => (
                      <pre key={path} className="markdown" aria-label={path}>{`// ${path}\n${text}`}</pre>
                    ))}
                  </details>
                )}
              </td>
              {c.passes > 1 && <td className="num mono">{i.pass}</td>}
              <td><Badge tone={i.solved ? "ok" : "bad"}>{i.solved ? t("solved") : i.request_failed ? t("request failed") : t("not solved")}</Badge></td>
              <td className="num mono">{i.hidden_total > 0 ? t("{hidden_passed} of {hidden_total}", { hidden_passed: i.hidden_passed, hidden_total: i.hidden_total }) : ""}</td>
              <td className="num mono">{i.steps}</td>
              <td className="num mono">{i.failed_calls}</td>
              <td className="num mono" style={{ whiteSpace: "nowrap" }}>{taskTime(i.seconds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Agents({ r }: { r: BenchResult }) {
  const a = r.agents!;
  return (
    <section className="card agents">
      <h3>{t("Multi-agent")}</h3>
      <LineChart title={t("Total tokens per second by agents")} xLabel={t("agents at once")} yLabel={t("total tok/s")} categorical series={[{ name: t("total tok/s"), points: a.levels.map((l) => ({ x: l.agents, y: l.aggregate_tps })) }]} />
      <LineChart
        title={t("Turn latency by agents")}
        xLabel={t("agents at once")}
        yLabel={t("seconds per turn")}
        categorical
        series={[
          { name: "p50", points: a.levels.map((l) => ({ x: l.agents, y: l.latency_p50_s })) },
          { name: "p95", points: a.levels.map((l) => ({ x: l.agents, y: l.latency_p95_s })) },
        ]}
      />
      <table>
        <thead>
          <tr><th className="num">{t("Agents")}</th><th className="num">{t("Total tok/s")}</th><th className="num">{t("Turn p50")}</th><th className="num">{t("Turn p95")}</th><th className="num">{t("To finish")}</th><th className="num">{t("Fairness")}</th><th className="num">{t("Errors")}</th><th className="num">{t("Cache reuse")}</th></tr>
        </thead>
        <tbody>
          {a.levels.map((l) => (
            <tr key={l.agents}>
              <td className="num">{l.agents}</td>
              <td className="num mono" title={t("{output_tokens} tokens in {wall_s}", { output_tokens: l.output_tokens, wall_s: seconds(l.wall_s) })}>{tps(l.aggregate_tps)}</td>
              <td className="num mono">{seconds(l.latency_p50_s)}</td>
              <td className="num mono">{seconds(l.latency_p95_s)}</td>
              <td className="num mono">{seconds(l.wall_s)}</td>
              <td className="num mono">{l.fairness ? `${l.fairness.toFixed(2)}x` : "n/a"}</td>
              <td className="num mono">{l.errors + l.timeouts}</td>
              <td className="num mono">{l.cache_reuse_pct == null ? t("not reported") : `${Math.round(l.cache_reuse_pct)}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {a.notes.length > 0 && <ul>{a.notes.map((n) => <li key={n}><FromData text={n} /></li>)}</ul>}
    </section>
  );
}

/** Put the two questions a Quick run answers ahead of the full settings and raw data. */
function QuickReadout({ r }: { r: BenchResult }) {
  if (r.suite !== "quick" || r.validity !== "valid" || r.settings_not_verified || r.source === "llmbench") return null;
  const chat = r.scenarios.find((s) => s.id === "chat");
  const long = r.scenarios.find((s) => s.id === "prefill-4k");
  if (!chat || !long) return null;
  const rows = [chat, long];
  if (rows.some((s) => s.errors.length || s.ended_early || s.concurrency !== 1 ||
    [s.ttft_s, s.decode_tps].some((stat) => !stat.n || !Number.isFinite(stat.median) || stat.median <= 0))) return null;

  return (
    <section className="card">
      <h3>{t("Quick results")}</h3>
      <table aria-label={t("Quick results")}>
        <thead>
          <tr><th>{t("Prompt")}</th><th className="num">{t("Wait for first token")}</th><th className="num">{t("Writing speed")}</th></tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <td>{s.id === "chat" ? t("Short chat") : t("4K prompt")}</td>
              <td className="num mono">{seconds(s.ttft_s.median)}</td>
              <td className="num mono">{tps(s.decode_tps.median)} tok/s</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">
        {t("These are medians. A model can write faster (decode) and still take longer to start (TTFT).")}
        {repeatUnavailable(r)
          ? ` ${t("Run Quick again and select both saved results to compare them.")}`
          : <>{" "}{rich("Change one setting, then choose {repeat} to compare it with this run.", { repeat: <strong>{t("Repeat this test")}</strong> })}</>}
      </p>
    </section>
  );
}

function Scenarios({ r }: { r: BenchResult }) {
  if (r.scenarios.length === 0) return null;
  const sized = r.scenarios.find((s) => s.prompt_sizing)?.prompt_sizing;
  return (
    <section className="card">
      <h3>{t("Scenarios")}</h3>
      <table aria-label={t("Scenarios")}>
        <thead>
          <tr>
            <th>{t("Scenario")}</th>
            <th className="num">{t("At once")}</th>
            <th className="num" title={t("Prompt tokens per request as the server counted them")}>{t("Prompt tok")}</th>
            <th className="num" title={t("Output tokens per request (median) of the most asked for: the length each rate was measured over")}>{t("Output tok")}</th>
            <th className="num">{t("Runs")}</th>
            <th className="num" title={t("Median ± standard deviation across runs")}>{t("TTFT s")}</th>
            <th className="num" title={t("Median ± standard deviation across runs")}>{t("Decode tok/s")}</th>
            <th className="num" title={t("Total output tokens per second, median ± standard deviation across rounds")}>{t("Total tok/s")}</th>
            <th className="num">{t("Errors")}</th>
          </tr>
        </thead>
        <tbody>
          {r.scenarios.map((s) => {
            const prompt = promptText(s);
            const early = (s.ended_early ?? 0) > 0;
            return (
              <tr key={s.id}>
                <td title={fromData(s.description)}>
                  {s.id}
                  {early && (
                    <>
                      {" "}
                      <Badge tone="warn" title={t("{ended_early} of {total} requests stopped under 80% of {max_tokens} tokens: this speed is for shorter runs and is not compared as a full-length run", { ended_early: s.ended_early ?? 0, total: requestCount(s), max_tokens: s.max_tokens })}>{t("ended early")}</Badge>
                    </>
                  )}
                </td>
                <td className="num">{s.concurrency}</td>
                <td className="num mono" title={prompt.title}>{prompt.text}</td>
                <td className="num mono" title={s.ignore_eos ? t("Fixed length: end of text ignored") : undefined}>{outputText(s)}</td>
                <td className="num">{requestCount(s)}</td>
                <td className="num mono" title={spreadTitle(s.ttft_s, 2)}>{spread(s.ttft_s, 2)}</td>
                <td className="num mono" title={spreadTitle(s.decode_tps)}>{spread(s.decode_tps)}</td>
                <td className="num mono" title={spreadTitle(s.round_tps)}>{s.round_tps?.n ? spread(s.round_tps) : tps(s.aggregate_tps)}</td>
                <td className="num">{s.errors.length}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="small subtle">
        {t("Rates are medians ± the standard deviation across runs; hover a number for its mean and range.{value}", { value: sized === "tokenize" ? ` ${t("Prompts were sized with the server's tokenizer.")}` : sized === "estimate" ? ` ${t("Prompts were sized by estimate (about 4 characters per token); the prompt column shows what the server counted.")}` : "" })}
      </p>
      <BarChart title={t("Decode speed by scenario")} unit="tok/s" rows={r.scenarios.map((s) => ({ label: `${s.id} (${outputText(s)} tok)`, value: s.decode_tps.median }))} />
    </section>
  );
}

function Settings({ r }: { r: BenchResult }) {
  const rows = settingRows(r);
  const legacy = legacySettings(r);
  if (rows.length === 0 && !legacy && !r.settings_not_verified) return null;
  return (
    <section className="card" aria-label={t("Settings")}>
      <h3>{t("Settings")}</h3>
      {r.settings_not_verified && (
        <Notice tone="warn">
          <strong>{t("Settings not verified.")}</strong>{" "}
          {t("The engine does not run what the profile says:")}
          <ul>
            {(r.settings_mismatch ?? []).map((m) => (
              <li key={m.setting}>{t("{setting}: profile {profile}, engine {engine}", { setting: settingName(m.setting), profile: m.profile, engine: m.engine })}</li>
            ))}
          </ul>
        </Notice>
      )}
      {rows.length > 0 ? (
        <table aria-label={t("Settings and their source")}>
          <thead><tr><th>{t("Setting")}</th><th>{t("Value")}</th><th>{t("Source")}</th></tr></thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.setting}>
                <td>{x.label}</td>
                <td className="mono">{x.differs ? `${x.value} !` : x.value}</td>
                <td className={x.provenance === "engine" ? "small" : "small subtle"}>{x.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        legacy && <p className="small muted">{t("Loaded as {legacy}.", { legacy })}</p>
      )}
    </section>
  );
}

export default function ResultDetail({ result: r, results, markdown, onMakeCard }: { result: BenchResult; results: BenchResult[]; markdown: string | null; onMakeCard?: (r: BenchResult) => void }) {
  const [exportError, setExportError] = useState<string | null>(null);
  const pair = findPair(results, r);
  const slots = savedSetup(r).slots;
  const runType = r.run_type ?? "suite";

  const handleExport = async (format: ResultExportFormat) => {
    setExportError(null);
    try {
      await exportResults([r], format);
    } catch (e) {
      setExportError(errorText(e));
    }
  };

  return (
    <article className="result-detail" aria-label={t("Result {id}", { id: r.id })}>
      <header className="row">
        <h2 className="mono">{r.id}</h2>
        <Chip>{runType}</Chip>
        {r.source === "llmbench" && <Badge>{t("imported from llmbench")}</Badge>}
        <Badge tone={r.validity === "valid" ? "ok" : r.validity === "noisy" ? "warn" : "bad"} dot>{t(r.validity)}</Badge>
        {r.settings_not_verified && <Badge tone="warn">{t("settings not verified")}</Badge>}
        {endedEarly(r).length > 0 && <Badge tone="warn">{t("ended early")}</Badge>}
        <span className="spacer" />
        {onMakeCard && canMakeCard(r) && <Button size="sm" icon="image" onClick={() => onMakeCard(r)}>{t("Make a card")}</Button>}
        <Menu
          label={t("Export this result")}
          buttonLabel="Export"
          icon="share"
          items={(["json", "markdown", "llmbench"] as const).map((f) => ({ label: t("Export as {export_label}", { export_label: EXPORT_LABEL[f] }), icon: "download", onSelect: () => void handleExport(f) }))}
        />
      </header>
      <p className="muted">
        {r.engine_version ? r.label ? `${ENGINE_NAMES[r.engine] ?? r.engine} ${r.engine_version} | ${r.model} | ${r.label}` : `${ENGINE_NAMES[r.engine] ?? r.engine} ${r.engine_version} | ${r.model}` : r.label ? `${ENGINE_NAMES[r.engine] ?? r.engine} | ${r.model} | ${r.label}` : `${ENGINE_NAMES[r.engine] ?? r.engine} | ${r.model}`}
      </p>
      <p className="small muted" aria-label={t("Recorded setup")}>
        {t("Thinking requested {thinking_requested}", { thinking_requested: t(r.thinking_requested || r.thinking || "default") })}
        {" · "}
        {t("observed {r}", { r: observedLabel(r) })}
        {" · "}
        {slots?.assumed ? t("parallel slots {value} (assumed)", { value: slots?.value || t("unknown") }) : t("parallel slots {value}", { value: slots?.value || t("unknown") })}
      </p>
      <ResultFeelLink result={r} />
      {exportError && <div className="notice error">{exportError}</div>}
      <ForcedWarning r={r} />
      {runType === "suite" && <QuickReadout r={r} />}
      <Settings r={r} />
      {runType === "parallel-sweep" && <Sweep r={r} />}
      {pair && <Pair off={pair[0]} on={pair[1]} />}
      {r.quality && <Quality r={r} />}
      {r.tool_check && <ToolCheck r={r} />}
      {r.code_check && <CodeCheck r={r} />}
      {(r.quality || r.tool_check || r.code_check) && <CheckStudy id={r.id} key={"study-" + r.id} />}
      {r.agents && <Agents r={r} />}
      {runType !== "parallel-sweep" && !r.agents && <Scenarios r={r} />}
      {["suite", "thinking-pair", "parallel-sweep"].includes(runType) && r.scenarios.length > 0 && r.endpoint.startsWith("loopback") &&
        <PerformanceTargets result={r} key={"targets-" + r.id} />}
      <ResultEvidence result={r} key={r.id} />
      {r.gpu ? <GpuTimeline gpu={r.gpu} /> : r.source !== "llmbench" && (
        <p className="small muted">{t("GPU power unavailable for this run. Anvil samples supported NVIDIA GPUs with nvidia-smi.")}</p>
      )}
      {r.validity_notes.length > 0 && (
        <section className="card">
          <h3>{t("Notes")}</h3>
          <ul>{r.validity_notes.map((n) => <li key={n}><FromData text={n} /></li>)}</ul>
        </section>
      )}
      {markdown && (
        <details>
          <summary>{t("Markdown report")}</summary>
          <pre className="markdown">{markdown}</pre>
        </details>
      )}
    </article>
  );
}
