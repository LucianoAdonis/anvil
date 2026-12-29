// One result in detail: thinking, run-type charts (sweep, pair, quality, agents), GPU timeline.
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

function Sweep({ r }: { r: BenchResult }) {
  const pts = sweepPoints(r);
  if (pts.length === 0) return null;
  const g = gains(pts);
  return (
    <section className="card">
      <h3>Parallel sweep</h3>
      <LineChart title="Total output tokens per second by requests in flight" xLabel="requests at once" yLabel="total tok/s" categorical series={[{ name: r.model, points: pts }]} />
      <table>
        <thead><tr><th className="num">At once</th><th className="num">Total tok/s</th><th className="num">Gain over 1</th><th className="num">Per request tok/s</th><th className="num">Output tokens</th></tr></thead>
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
      <h3>Thinking off and on</h3>
      <p className="muted">What thinking costs on this engine and model. This is not an engine comparison: tok/s counts thinking tokens, so the time per request is the number to read.</p>
      <table>
        <thead>
          <tr><th>Scenario</th><th className="num">Decode off</th><th className="num">Decode on</th><th className="num">Seconds off</th><th className="num">Seconds on</th><th className="num">Tokens off</th><th className="num">Tokens on</th><th className="num">Slower</th></tr>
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
        title="Seconds per request, thinking off and on"
        unit="s"
        rows={rows.flatMap((x) => [
          { label: `${x.scenario} off`, value: x.offSeconds ?? 0, tone: "ok" as const },
          { label: `${x.scenario} on`, value: x.onSeconds ?? 0, tone: "warn" as const },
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
      <h3>Quality check</h3>
      <div className="row">
        <span className="big">{pct(q.accuracy)}</span>
        <span>{q.passed} of {q.questions} correct</span>
        {q.accuracy_high ? <span className="muted" title="Wilson 95% interval: with about 40 questions, one answer moves accuracy by 2.5 points">95% interval {pct(q.accuracy_low ?? 0)} to {pct(q.accuracy_high)}</span> : null}
        <span className="muted">{seconds(q.total_s)} in all, {seconds(q.mean_latency_s)} per question, {tps(q.output_tps)} tok/s</span>
      </div>
      <p className="muted">{q.disclaimer}</p>
      <BarChart
        title="Accuracy by category"
        unit="%"
        rows={Object.entries(q.by_category).map(([k, v]) => ({ label: `${k} (${v.passed}/${v.total})`, value: v.total ? (100 * v.passed) / v.total : 0 }))}
      />
      {failed.length > 0 && (
        <details>
          <summary>{failed.length} missed</summary>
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
  const t = r.tool_check!;
  const label = (m: string) => (m === "loadout" ? "Loadout (needed tools only)" : "All 40 tools in full");
  const missed = t.items.filter((i) => !i.passed);
  return (
    <section className="card tool-check">
      <h3>Tool check</h3>
      <div className="row">
        <span className="big">{TOOL_VERDICT[t.verdict] ?? t.verdict}</span>
        <span className="muted">{seconds(t.total_s)} in all</span>
      </div>
      <p className="muted">{t.disclaimer}</p>
      <table>
        <thead>
          <tr><th>Tools sent</th><th className="num">Passed</th><th className="num">Tool tokens per step</th><th className="num">Bad calls</th><th className="num">Calls written as text</th><th className="num">Per task</th></tr>
        </thead>
        <tbody>
          {t.modes.map((m) => (
            <tr key={m.mode}>
              <td>{label(m.mode)}</td>
              <td className="num mono">{m.passed} of {m.total}</td>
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
          <summary>{missed.length} missed</summary>
          <ul>
            {missed.map((i) => (
              <li key={`${i.mode}-${i.task}`}><span className="mono">{i.task}</span> ({i.mode === "loadout" ? "loadout" : "all tools"}): {i.problem}</li>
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
      <h3>Code check</h3>
      <div className="row">
        <span className="big">Solved {c.solved} of {c.tasks}</span>
        <span className="muted">
          {taskTime(c.median_seconds)} per task{wh != null ? `, ${wh.toFixed(2)} Wh per solved ${c.passes > 1 ? "attempt" : "task"} (GPU only)` : ""}, {taskTime(c.total_s)} in all{c.cost_usd != null ? `, ${aboutUsd(c.cost_usd)}` : ""}
        </span>
      </div>
      {c.passes > 1 && (
        <p>Each task ran {c.passes} times and counts only when every run solved it. {c.sometimes} {c.sometimes === 1 ? "was" : "were"} solved only sometimes.</p>
      )}
      {c.usage && (
        <p className="small muted">{c.usage.input_tokens.toLocaleString("en-US")} tokens in ({c.usage.cached_tokens.toLocaleString("en-US")} from cache), {c.usage.output_tokens.toLocaleString("en-US")} out.</p>
      )}
      <p className="muted">{c.disclaimer}</p>
      <table>
        <thead>
          <tr><th>Task</th>{c.passes > 1 && <th className="num">Run</th>}<th>Result</th><th className="num">Hidden tests</th><th className="num">Steps</th><th className="num">Failed calls</th><th className="num">Time</th></tr>
        </thead>
        <tbody>
          {c.items.map((i) => (
            <tr key={`${i.task}-${i.pass}`}>
              <td>
                {i.title}
                {i.problem && <div className="cell-sub">{i.problem}</div>}
                {Object.keys(i.work ?? {}).length > 0 && (
                  <details>
                    <summary>What it wrote</summary>
                    {Object.entries(i.work!).map(([path, text]) => (
                      <pre key={path} className="markdown" aria-label={path}>{`// ${path}\n${text}`}</pre>
                    ))}
                  </details>
                )}
              </td>
              {c.passes > 1 && <td className="num mono">{i.pass}</td>}
              <td><Badge tone={i.solved ? "ok" : "bad"}>{i.solved ? "solved" : i.request_failed ? "request failed" : "not solved"}</Badge></td>
              <td className="num mono">{i.hidden_total > 0 ? `${i.hidden_passed} of ${i.hidden_total}` : ""}</td>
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
      <h3>Multi-agent</h3>
      <LineChart title="Total tokens per second by agents" xLabel="agents at once" yLabel="total tok/s" categorical series={[{ name: "total tok/s", points: a.levels.map((l) => ({ x: l.agents, y: l.aggregate_tps })) }]} />
      <LineChart
        title="Turn latency by agents"
        xLabel="agents at once"
        yLabel="seconds per turn"
        categorical
        series={[
          { name: "p50", points: a.levels.map((l) => ({ x: l.agents, y: l.latency_p50_s })) },
          { name: "p95", points: a.levels.map((l) => ({ x: l.agents, y: l.latency_p95_s })) },
        ]}
      />
      <table>
        <thead>
          <tr><th className="num">Agents</th><th className="num">Total tok/s</th><th className="num">Turn p50</th><th className="num">Turn p95</th><th className="num">To finish</th><th className="num">Fairness</th><th className="num">Errors</th><th className="num">Cache reuse</th></tr>
        </thead>
        <tbody>
          {a.levels.map((l) => (
            <tr key={l.agents}>
              <td className="num">{l.agents}</td>
              <td className="num mono" title={`${l.output_tokens} tokens in ${seconds(l.wall_s)}`}>{tps(l.aggregate_tps)}</td>
              <td className="num mono">{seconds(l.latency_p50_s)}</td>
              <td className="num mono">{seconds(l.latency_p95_s)}</td>
              <td className="num mono">{seconds(l.wall_s)}</td>
              <td className="num mono">{l.fairness ? `${l.fairness.toFixed(2)}x` : "n/a"}</td>
              <td className="num mono">{l.errors + l.timeouts}</td>
              <td className="num mono">{l.cache_reuse_pct == null ? "not reported" : `${Math.round(l.cache_reuse_pct)}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {a.notes.length > 0 && <ul>{a.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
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
      <h3>Quick results</h3>
      <table aria-label="Quick results">
        <thead>
          <tr><th>Prompt</th><th className="num">Wait for first token</th><th className="num">Writing speed</th></tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <td>{s.id === "chat" ? "Short chat" : "4K prompt"}</td>
              <td className="num mono">{seconds(s.ttft_s.median)}</td>
              <td className="num mono">{tps(s.decode_tps.median)} tok/s</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">
        These are medians. A model can write faster (decode) and still take longer to start (TTFT).
        {repeatUnavailable(r)
          ? " Run Quick again and select both saved results to compare them."
          : <> Change one setting, then choose <strong>Repeat this test</strong> to compare it with this run.</>}
      </p>
    </section>
  );
}

function Scenarios({ r }: { r: BenchResult }) {
  if (r.scenarios.length === 0) return null;
  const sized = r.scenarios.find((s) => s.prompt_sizing)?.prompt_sizing;
  return (
    <section className="card">
      <h3>Scenarios</h3>
      <table aria-label="Scenarios">
        <thead>
          <tr>
            <th>Scenario</th>
            <th className="num">At once</th>
            <th className="num" title="Prompt tokens per request as the server counted them">Prompt tok</th>
            <th className="num" title="Output tokens per request (median) of the most asked for: the length each rate was measured over">Output tok</th>
            <th className="num">Runs</th>
            <th className="num" title="Median ± standard deviation across runs">TTFT s</th>
            <th className="num" title="Median ± standard deviation across runs">Decode tok/s</th>
            <th className="num" title="Total output tokens per second, median ± standard deviation across rounds">Total tok/s</th>
            <th className="num">Errors</th>
          </tr>
        </thead>
        <tbody>
          {r.scenarios.map((s) => {
            const prompt = promptText(s);
            const early = (s.ended_early ?? 0) > 0;
            return (
              <tr key={s.id}>
                <td title={s.description}>
                  {s.id}
                  {early && (
                    <>
                      {" "}
                      <Badge tone="warn" title={`${s.ended_early} of ${requestCount(s)} requests stopped under 80% of ${s.max_tokens} tokens: this speed is for shorter runs and is not compared as a full-length run`}>ended early</Badge>
                    </>
                  )}
                </td>
                <td className="num">{s.concurrency}</td>
                <td className="num mono" title={prompt.title}>{prompt.text}</td>
                <td className="num mono" title={s.ignore_eos ? "Fixed length: end of text ignored" : undefined}>{outputText(s)}</td>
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
        Rates are medians ± the standard deviation across runs; hover a number for its mean and range.
        {sized === "tokenize" ? " Prompts were sized with the server's tokenizer." : sized === "estimate" ? " Prompts were sized by estimate (about 4 characters per token); the prompt column shows what the server counted." : ""}
      </p>
      <BarChart title="Decode speed by scenario" unit="tok/s" rows={r.scenarios.map((s) => ({ label: `${s.id} (${outputText(s)} tok)`, value: s.decode_tps.median }))} />
    </section>
  );
}

function Settings({ r }: { r: BenchResult }) {
  const rows = settingRows(r);
  const legacy = legacySettings(r);
  if (rows.length === 0 && !legacy && !r.settings_not_verified) return null;
  return (
    <section className="card" aria-label="Settings">
      <h3>Settings</h3>
      {r.settings_not_verified && (
        <Notice tone="warn">
          <strong>Settings not verified.</strong> The engine does not run what the profile says:
          <ul>
            {(r.settings_mismatch ?? []).map((m) => (
              <li key={m.setting}>{settingName(m.setting)}: profile {m.profile}, engine {m.engine}</li>
            ))}
          </ul>
        </Notice>
      )}
      {rows.length > 0 ? (
        <table aria-label="Settings and their source">
          <thead><tr><th>Setting</th><th>Value</th><th>Source</th></tr></thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.setting}>
                <td>{x.label}</td>
                <td className="mono">{x.value}{x.differs ? " !" : ""}</td>
                <td className={x.provenance === "engine" ? "small" : "small subtle"}>{x.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        legacy && <p className="small muted">Loaded as {legacy}.</p>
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
    <article className="result-detail" aria-label={`Result ${r.id}`}>
      <header className="row">
        <h2 className="mono">{r.id}</h2>
        <Chip>{runType}</Chip>
        {r.source === "llmbench" && <Badge>imported from llmbench</Badge>}
        <Badge tone={r.validity === "valid" ? "ok" : r.validity === "noisy" ? "warn" : "bad"} dot>{r.validity}</Badge>
        {r.settings_not_verified && <Badge tone="warn">settings not verified</Badge>}
        {endedEarly(r).length > 0 && <Badge tone="warn">ended early</Badge>}
        <span className="spacer" />
        {onMakeCard && canMakeCard(r) && <Button size="sm" icon="image" onClick={() => onMakeCard(r)}>Make a card</Button>}
        <Menu
          label="Export this result"
          buttonLabel="Export"
          icon="share"
          items={(["json", "markdown", "llmbench"] as const).map((f) => ({ label: `Export as ${EXPORT_LABEL[f]}`, icon: "download", onSelect: () => void handleExport(f) }))}
        />
      </header>
      <p className="muted">
        {ENGINE_NAMES[r.engine] ?? r.engine}{r.engine_version ? ` ${r.engine_version}` : ""} | {r.model}
        {r.label ? ` | ${r.label}` : ""}
      </p>
      <p className="small muted" aria-label="Recorded setup">
        Thinking requested {r.thinking_requested || r.thinking || "default"} · observed {observedLabel(r)} · parallel slots {slots?.value || "unknown"}{slots?.assumed && " (assumed)"}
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
        <p className="small muted">GPU power unavailable for this run. Anvil samples supported NVIDIA GPUs with nvidia-smi.</p>
      )}
      {r.validity_notes.length > 0 && (
        <section className="card">
          <h3>Notes</h3>
          <ul>{r.validity_notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </section>
      )}
      {markdown && (
        <details>
          <summary>Markdown report</summary>
          <pre className="markdown">{markdown}</pre>
        </details>
      )}
    </article>
  );
}
