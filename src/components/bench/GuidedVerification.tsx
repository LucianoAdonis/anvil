import { useEffect, useState } from "react";
import { api, benchApi, type BenchResult, type RepeatPreview, type VerificationReview } from "../../lib/api";
import { dateTime, errorText } from "../../lib/format";
import { msg, t } from "../../lib/i18n";
import { remaining, resetVerification, startStep, useVerification } from "../../lib/verification";
import { Button, Drawer, Notice, Select, TableWrap } from "../ui";
import { ComparisonExport } from "./ComparisonExport";
import { repeatUnavailable } from "./logic";
import { SetupDiff } from "./RepeatTest";
import "./verification.css";

const order = ["A1", "B1", "B2", "A2"];
const trends = {
  improved: msg("B was faster"), regressed: msg("B was slower"),
  unchanged: msg("Unchanged"), within_noise: msg("Within noise"), review: msg("Inconclusive"),
};
const reasons = {
  order: msg("Check that four distinct runs used the two builds in A, B, B, A order."),
  setup: msg("Check model, profile, context, quantization, cache, flash attention and reported slots."),
  thinking: msg("Use the same thinking state and check that every run observed it."),
  workload: msg("Use four complete, valid Quick runs with five 4K timings each."),
  conditions: msg("Check the pause, power changes and heavy background tasks. Retry under stable conditions."),
  timing: msg("Review the 4K warnings in the saved results before drawing a conclusion."),
  disagreement: msg("The change did not repeat in both orders. Keep all four measurements."),
};

function Verdict({ review }: { review: VerificationReview }) {
  return <>
    <div className="verify-verdict">
      <span className="small muted">{t("4K prompt · first token")}</span>
      <h3>{t(trends[review.trend])}</h3>
      <div className="verify-pairs">{review.pairs.map((trend, i) => <span key={i}>{i ? "B2 → A2" : "A1 → B1"} · {t(trends[trend])}</span>)}</div>
      <p className="small">{t("Both pairs measure B against A. Lower is better. The noise threshold is twice the larger coefficient of variation in each pair.")}</p>
      {review.reasons.map((reason) => <p key={reason}>{t(reasons[reason])}</p>)}
    </div>
    <ComparisonExport text={review.markdown} verification />
  </>;
}

interface Props {
  results: BenchResult[];
  busy: boolean;
  onClose: () => void;
  onStart: (job: number) => void;
}

export function GuidedVerification({ results, busy, onClose, onStart }: Props) {
  const { plan, job, starting, error, temporary } = useVerification();
  const eligible = results.filter((r) => r.engine === "llamacpp" && (r.run_type ?? "suite") === "suite" &&
    r.suite === "quick" && !repeatUnavailable(r) && (r.thinking === "on" || r.thinking === "off"));
  const [choice, setChoice] = useState("");
  const template = eligible.find((r) => r.id === (plan?.template ?? (choice || eligible[0]?.id)));
  const [delay, setDelay] = useState("180");
  const pause = plan?.pause ?? Number(delay);
  const [inspect, setInspect] = useState(false);
  const [reset, setReset] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const [now, setNow] = useState(Date.now);
  const [attempt, setAttempt] = useState(0);
  const [index, setIndex] = useState("");
  const [preview, setPreview] = useState<RepeatPreview | null>(null);
  const [review, setReview] = useState<VerificationReview | null>(null);
  const [failure, setFailure] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const done = plan?.runs.length ?? 0;
  const complete = done === 4;
  const saved = plan?.runs.map((s) => results.find((r) => r.id === s.id)) ?? [];
  const missing = !!plan && (!template || saved.some((r) => !r));
  const seconds = remaining(plan, plan ? Math.max(now, plan.finished) : now);
  const waiting = seconds > 0;
  const active = job != null || starting;
  const id = template?.id;
  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [waiting]);

  useEffect(() => {
    let live = true;
    setCancelError("");
    setPreview(null);
    setIndex("");
    setConfirmed(false);
    setReview(null);
    setFailure("");
    if (window.__ANVIL_PREVIEW__ || missing || !id || active || waiting) return;
    const failed = (e: unknown) => { if (live) setFailure(errorText(e)); };
    if (plan && complete) {
      benchApi.verificationReview(id, plan.runs, plan.pause).then((v) => { if (live) setReview(v); }).catch(failed);
    } else {
      benchApi.repeatPreview(id).then((v) => {
        if (!live) return;
        setPreview(v);
        if (v.targets.length === 1) setIndex("0");
      }).catch(failed);
    }
    return () => { live = false; };
  }, [id, plan, active, complete, waiting, missing, attempt]);

  const target = index ? preview?.targets[Number(index)] : undefined;
  const build = target?.version?.trim();
  const expected = saved[done === 2 ? 1 : 0]?.engine_version;
  const wrong = done === 1 ? build === expected : done > 1 && build !== expected;
  const first = saved[0]?.engine_state;
  const different = first && (first.parallel !== target?.slots || first.context !== target?.context);
  const short = (target?.context ?? 0) < (preview?.recipe.context_needed ?? 0);
  const problem = !target ? null : !build || build.toLowerCase() === "unknown"
    ? t("Choose a server that reports its build.")
    : wrong ? done === 1 ? t("Load a different build for B.") : t("Return to build {build}.", { build: expected ?? "?" })
    : !target.slots || !target.context || short || different
      ? t("Use sufficient context and the same reported context and slots as A1.") : null;
  const invalidDelay = !Number.isInteger(pause) || pause < 1 || pause > 600;
  const step = order[done];
  const refresh = () => setAttempt((n) => n + 1);

  return <Drawer title={t("Verify a build change")} subtitle={t("llama.cpp · Quick · Four fresh runs")} width={720} onClose={onClose}>
    <div className="stack verification">
      <ol className="verify-steps" aria-label={t("Run order")}>
        {order.map((name, i) => <li key={name} aria-current={i === done ? "step" : undefined} className={i < done ? "verified-step" : ""}>
          <strong>{name}</strong><span>{i < done ? t("Saved") : i === done ? active ? t("Running") : t("Next") : t("Pending")}</span>
        </li>)}
      </ol>
      {temporary && <Notice tone="warn">{t("Local storage is unavailable. Keep Anvil open to retain this sequence.")}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {cancelError && <Notice tone="error">{cancelError}</Notice>}
      {window.__ANVIL_PREVIEW__ ? <Notice tone="info">{t("In the desktop app, load two llama.cpp builds in turn to verify a 4K timing change. The browser preview has no local measurements.")}</Notice>
        : missing ? <Notice tone="warn">{t("A saved result is missing. Start a new verification to avoid mixing runs.")}</Notice>
        : !template ? <Notice tone="info">{t("First save a local llama.cpp Quick speed test with thinking off or on. Open this guide again after it finishes.")}</Notice>
        : <>
          {!done && !active && <>
            <p>{t("Does an update change the wait for the first token? Run both builds twice in opposite orders. The saved test supplies the settings only.")}</p>
            <Select label={t("Quick test to repeat")} value={id} onChange={(e) => setChoice(e.target.value)} data-autofocus>
              {eligible.map((r) => <option key={r.id} value={r.id}>{r.model} · {r.engine_version} · {dateTime(r.created_at)} · {t(r.thinking)}</option>)}
            </Select>
            <label className="row verify-delay">{t("Minimum pause between runs (seconds)")}
              <input type="number" min={1} max={600} step={1} value={delay} onChange={(e) => setDelay(e.target.value)} />
            </label>
            {invalidDelay && <Notice tone="warn">{t("Choose a whole number from 1 to 600 seconds.")}</Notice>}
          </>}
          {plan && <TableWrap><table aria-label={t("Verification progress")}>
            <thead><tr><th>{t("Run##noun")}</th><th>{t("Engine build")}</th><th>{t("4K median")}</th><th>{t("Pause##duration")}</th><th>{t("Power source##verification")}</th><th>{t("GPU load")}</th></tr></thead>
            <tbody>{plan.runs.map((s, i) => {
              const ms = saved[i]?.scenarios.find((sc) => sc.id === "prefill-4k")?.ttft_s.median;
              const validity = saved[i]?.validity;
              return <tr key={s.id}><th scope="row">{order[i]}
                {validity === "noisy" && <div className="small">{t("Noisy run")}</div>}
                {validity === "invalid" && <div className="small">{t("Invalid run")}</div>}
              </th><td>{saved[i]?.engine_version}</td><td>{ms ? Math.round(ms * 1000) + " ms" : "?"}</td>
                <td>{i ? s.wait_s + " s" : "–"}</td><td>{s.battery == null ? "?" : s.battery ? t("Battery") : "AC"}</td><td>{s.gpu_pct == null ? "?" : s.gpu_pct + "%"}</td></tr>;
            })}</tbody>
          </table></TableWrap>}
          {failure && <Notice tone="error">{failure} <Button size="sm" onClick={refresh}>{t("Retry")}</Button></Notice>}
          {complete ? review ? <Verdict review={review} /> : !failure && <p role="status">{t("Reviewing four saved runs…")}</p>
            : active ? <>
              <p role="status">{t("Running {step}. You can close this panel and return to the guide.", { step })}</p>
              {job != null && <Button icon="stop" onClick={() => void api.jobCancel(job).catch((e) => setCancelError(errorText(e)))}>{t("Cancel")}</Button>}
            </> : <>
              <strong>{done === 0 ? t("A1 · Load the original build.") : done === 1 ? t("B1 · Switch to the new build.") : done === 2 ? t("B2 · Repeat the new build.") : t("A2 · Return to the original build.")}</strong>
              <p className="small muted">{t("Load {model} yourself. Keep the same file, backend, offload and cache settings. Anvil checks the loaded server again before each run.", { model: template.model })}</p>
              {waiting ? <p className="verify-verdict">{t("Cooling down · {seconds} s remaining", { seconds })}</p> : <>
                {!preview && !failure && <p role="status">{t("Checking loaded local models…")}</p>}
                {preview?.targets.length === 0 && <Notice tone="warn">{t("No matching local model is loaded. Check the build and refresh.")}</Notice>}
                {preview && preview.targets.length > 1 && <Select label={t("Loaded model")} value={index} onChange={(e) => { setIndex(e.target.value); setConfirmed(false); }}>
                  <option value="" disabled>{t("Choose a matching instance")}</option>
                  {preview.targets.map((x,i) => <option key={i} value={i}>{x.version} · {x.endpoint}</option>)}
                </Select>}
                {target && <SetupDiff baseline={saved[0] ?? template} current={target} />}
                {problem && <Notice tone="warn">{problem}</Notice>}
                <label className="verify-check"><input type="checkbox" checked={inspect} onChange={(e) => setInspect(e.target.checked)} />
                  {t("Check other programs before each run. Retain only CPU load and the number of heavy tasks.")}</label>
                <label className="verify-check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  {t("I checked the build and kept the model and settings fixed. Thinking requested: {state}.", { state: t(template.thinking) })}</label>
                {busy && <Notice tone="warn">{t("Wait for the current benchmark or queue to finish.")}</Notice>}
                <div className="row repeat-actions">
                  <Button icon="refresh" onClick={refresh}>{t("Refresh setup")}</Button>
                  <span className="spacer" />
                  <Button icon="play" variant="primary" disabled={busy || !!problem || !target || invalidDelay || !confirmed}
                    onClick={() => { if (target) void startStep(template.id, pause, target, inspect, onStart); }}>{t("Run {step}", { step })}</Button>
                </div>
              </>}
            </>}
        </>}
      {plan && !active && <div className="row">
        {!reset ? <Button variant="ghost" onClick={() => setReset(true)}>{t("Start a new verification")}</Button> : <>
          <span className="small">{t("Clear this sequence and report? Individual results stay in history.")}</span>
          <Button onClick={() => setReset(false)}>{t("Cancel")}</Button>
          <Button variant="danger" onClick={() => { resetVerification(); setReset(false); setChoice(""); }}>{t("Clear sequence")}</Button>
        </>}
      </div>}
    </div>
  </Drawer>;
}
