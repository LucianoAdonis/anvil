import { useEffect, useState } from "react";
import { autoValue, benchApi, ENGINE_NAMES, type BenchResult, type RepeatPreview, type RepeatReview, type RepeatTarget } from "../../lib/api";
import { dateTime, errorText } from "../../lib/format";
import { Badge, Button, Drawer, Notice, Select, TableWrap, type Tone } from "../ui";
import { observedLabel, repeatUnavailable, settingRows } from "./logic";
import { tokensText } from "./context";
import { msg, t } from "../../lib/i18n";

function runLabel(r: BenchResult) {
  return [dateTime(r.created_at), r.model, ENGINE_NAMES[r.engine], r.engine_version, r.suite,
    r.run_type === "thinking-pair" && `thinking ${r.thinking}`, r.label].filter(Boolean).join(" · ");
}

function reading(value: unknown, assumed = false) {
  return value == null || value === "" ? null : { value: String(value), assumed };
}

function flash(v?: boolean | null) {
  return v == null ? null : v ? "on" : "off";
}

export function savedSetup(r: BenchResult) {
  const settings = settingRows(r);
  function value(key: string, legacy: unknown, fallback?: unknown) {
    const row = settings.find((s) => s.setting === key);
    if (row && row.provenance !== "unknown") return reading(row.value, row.provenance === "profile");
    if (!row && legacy != null) return reading(legacy, r.engine_state?.source === "profile");
    return reading(fallback, true);
  }
  const state = r.engine_state;
  return {
    version: reading(r.engine_version), endpoint: reading(r.endpoint),
    context: value("context", state?.context, autoValue(r.profile?.context)),
    slots: value("slots", state?.parallel, autoValue(r.profile?.parallel)),
    quant: value("quant", state?.quant),
    kv_type: value("kv_type", state?.kv_type, r.profile?.kv_cache),
    flash_attention: value("flash_attention", flash(state?.flash_attention), flash(r.profile?.flash_attention)),
  };
}

function display(cell: ReturnType<typeof reading>) {
  if (!cell) return t("Unknown");
  return cell.assumed ? t("{value} (assumed)", { value: cell.value }) : cell.value;
}

const fields = { version: msg("Engine build"), endpoint: msg("Endpoint class"), context: msg("Context"), slots: msg("Parallel slots"), quant: msg("Quantization"), kv_type: msg("KV cache"), flash_attention: msg("Flash attention") };

/** Use the same view for the live preview and for what the finished run actually reported. */
export function SetupDiff({ baseline, current, ordinary = false }: { baseline: BenchResult; current: RepeatTarget | BenchResult; ordinary?: boolean }) {
  const before = savedSetup(baseline);
  const finished = "scenarios" in current;
  const after = finished ? savedSetup(current) : {
    version: reading(current.version), endpoint: reading(current.endpoint), context: reading(current.context),
    slots: reading(current.slots), quant: reading(current.quant), kv_type: reading(current.kv_type),
    flash_attention: reading(flash(current.flash_attention)),
  };
  return (
    <TableWrap>
      <table className="repeat-setup" aria-label={t("Setup comparison")}>
        <thead><tr><th>{t("Setting")}</th><th>{ordinary ? "A" : t("Baseline")}</th><th>{ordinary ? "B" : finished ? t("Repeat") : t("Loaded now")}</th></tr></thead>
        <tbody>
          {(Object.keys(fields) as (keyof typeof fields)[]).map((key) => {
            const a = before[key];
            const b = after[key];
            const sameUnits = key !== "context" || baseline.engine === current.engine;
            const changed = sameUnits && a && b && !a.assumed && !b.assumed && a.value !== b.value;
            return (
              <tr key={key} className={changed ? "repeat-changed" : undefined}>
                <th scope="row">{t(fields[key])}</th><td>{display(a)}</td>
                <td>{display(b)} {changed && <Badge tone="accent">{t("Changed")}</Badge>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableWrap>
  );
}

interface Props {
  baseline: BenchResult;
  results: BenchResult[];
  busy: boolean;
  onClose: () => void;
  onStarted: (job: number, original: BenchResult) => void;
}

export function RepeatTest({ baseline, results, busy, onClose, onStarted }: Props) {
  const [id, setId] = useState(baseline.id);
  const [refresh, setRefresh] = useState(0);
  const [preview, setPreview] = useState<RepeatPreview | null>(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const r = results.find((item) => item.id === id);

  useEffect(() => {
    let active = true;
    benchApi.repeatPreview(id).then((data) => {
      if (!active) return;
      setPreview(data);
      // Several matches can share a public file name. Make the user choose.
      setSelected(data.targets.length === 1 ? "0" : "");
    }).catch((e) => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  }, [id, refresh]);

  function reload(nextId: string) {
    setPreview(null);
    setSelected("");
    setError(null);
    setId(nextId);
    setRefresh((n) => n + 1);
  }

  const target = selected !== "" ? preview?.targets[Number(selected)] : undefined;
  const needed = preview?.recipe.context_needed;
  const short = needed != null && target?.context != null && target.context < needed;
  const disabled = busy || starting || !r || !target || short || !!error;
  async function start() {
    if (disabled || !target || !r) return;
    setStarting(true);
    try {
      const job = await benchApi.repeatStart(id, target);
      onStarted(job, r);
    } catch (e) {
      setError(errorText(e));
      setStarting(false);
    }
  }

  return (
    <Drawer title={t("Repeat this test")} subtitle={t("Review the baseline and the loaded model")} width={680} onClose={() => { if (!starting) onClose(); }}>
      <form className="stack repeat-form" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <Select label={t("Saved baseline")} data-autofocus value={id} disabled={starting} onChange={(e) => reload(e.target.value)}>
          {results.filter((item) => !repeatUnavailable(item)).map((item) =>
            <option key={item.id} value={item.id}>{runLabel(item)}</option>)}
        </Select>
        {r && (
          <div className="repeat-workload">
            <strong>{preview?.recipe.workload ?? r.suite}</strong>
            <div>{ENGINE_NAMES[r.engine]} · {r.model}</div>
            <div className="small muted">{t("Thinking requested {thinking}", { thinking: t(r.thinking) })}{" · "}{t("observed {r}", { r: observedLabel(r) })}{" · "}{r.profile ? t("Saved profile {name}", { name: r.profile.name }) : t("No profile")}</div>
            {r.run_type === "thinking-pair" && <p>{t("Both halves will run. The comparison opens for thinking {thinking}.", { thinking: t(r.thinking) })}</p>}
            {r.profile && <p className="small">{t("Uses the request settings saved with this test. Changes to the profile since then do not apply. Server settings stay as loaded.")}</p>}
          </div>
        )}
        {r && (r.validity !== "valid" || r.settings_not_verified) && <Notice tone="warn">{t("The baseline has warnings. You can repeat it, but check the original notes before judging a change.")}</Notice>}
        {!r && <Notice tone="warn">{t("The saved baseline is no longer available. Choose another result.")}</Notice>}
        {!preview && !error && <p role="status">{t("Checking loaded local models…")}</p>}
        {error && <Notice tone="error">{error}</Notice>}
        {preview && r && preview.targets.length === 0 && (
          <Notice tone="warn">{t("Load {model} in {engine_names} on this computer, then refresh. Anvil will only use a matching local chat model.", { model: r.model, engine_names: ENGINE_NAMES[r.engine] })}</Notice>
        )}
        {preview && preview.targets.length > 1 && (
          <Select label={t("Loaded model")} value={selected} onChange={(e) => setSelected(e.target.value)} disabled={starting}>
            <option value="" disabled>{t("Choose a matching instance")}</option>
            {preview.targets.map((entry, i) => <option key={i} value={i}>{entry.endpoint} · {entry.model} · {entry.version ?? t("Unknown build")}</option>)}
          </Select>
        )}
        {r && target && <SetupDiff baseline={r} current={target} />}
        {short && <Notice tone="warn">{t("This test needs at least {needed} tokens per request. Reload with more context and refresh.", { needed: tokensText(needed) })}</Notice>}
        {busy && <Notice tone="warn">{t("Wait for the current benchmark or queue to finish.")}</Notice>}
        <p className="small muted">{t("Confirm the model file and any unknown settings. Anvil checks the target again before running, then saves a separate result and compares it with this baseline.")}</p>
        <div className="row repeat-actions">
          <Button icon="refresh" onClick={() => reload(id)} disabled={starting}>{t("Refresh setup")}</Button>
          <span className="spacer" />
          <Button variant="ghost" onClick={onClose} disabled={starting}>{t("Cancel")}</Button>
          <Button type="submit" icon="play" variant="primary" loading={starting} disabled={disabled}>{starting ? t("Checking setup") : t("Run repeat")}</Button>
        </div>
      </form>
    </Drawer>
  );
}

const labels: Record<RepeatReview["measures"][number]["trend"], [string, Tone]> = {
  improved: [msg("Improved"), "ok"], regressed: [msg("Regressed"), "bad"], unchanged: [msg("Unchanged"), "neutral"],
  within_noise: [msg("Within noise"), "neutral"], review: [msg("Review"), "warn"],
};

// Only translate known Quick metrics. Preserve custom labels exactly as recorded.
const quickMetrics = new Set<string>([
  msg("Short chat · first token"),
  msg("Short chat · writing"),
  msg("4K prompt · first token"),
  msg("4K prompt · writing"),
  msg("4K prompt · prompt processing"),
]);
const metricLabel = (name: string) => quickMetrics.has(name) ? t(name) : name;

export function RepeatSummary({ review }: { review: RepeatReview }) {
  const [filter, setFilter] = useState("all");
  const trends = (Object.keys(labels) as (keyof typeof labels)[]).filter((trend) => review.measures.some((m) => m.trend === trend));
  const visible = review.measures.filter((m) => filter === "all" || m.trend === filter);
  const counts = trends.map((trend) => {
    const n = review.measures.filter((m) => m.trend === trend).length;
    return n + " " + (trend === "review" ? t("to review") : t(labels[trend][0]).toLowerCase());
  });
  return (
    <div className="stack repeat-summary">
      <div className="row">
        <h3>{t("What changed")}</h3>
        <span className="small muted">{counts.join(" · ")}</span>
        {trends.length > 1 && (
          <>
            <span className="spacer" />
            <select aria-label={t("Show measures")} value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="all">{t("All measures")}</option>
              {trends.map((trend) => <option key={trend} value={trend}>{t(labels[trend][0])}</option>)}
            </select>
          </>
        )}
      </div>
      {review.notes.map((note) => <Notice key={note} tone="warn">{note}</Notice>)}
      {review.measures.length ? (
        <TableWrap>
          <table aria-label={t("Changes since baseline")}>
            <thead><tr><th>{t("Measure")}</th><th className="num">{t("Baseline")}</th><th className="num">{t("Repeat")}</th><th className="num">{t("Change")}</th><th>{t("Result")}</th></tr></thead>
            <tbody>
              {visible.map((m) => (
                <tr key={m.metric}>
                  <th scope="row">
                    {metricLabel(m.metric)}
                    {m.detail && (m.trend === "review"
                      ? <div className="cell-sub">{m.detail}</div>
                      : <details><summary aria-label={t("How this was judged for {metric}", { metric: metricLabel(m.metric) })}>{t("How this was judged")}</summary><span className="small muted">{m.detail}</span></details>
                    )}
                  </th>
                  <td className="num mono">{m.before}</td><td className="num mono">{m.after}</td>
                  <td className="num mono">{m.delta}</td>
                  <td><Badge tone={labels[m.trend][1]}>{t(labels[m.trend][0])}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : <Notice tone="warn">{t("No shared measurements. Review the original results.")}</Notice>}
      <p className="small muted">
        {review.measures.some((m) => m.trend === "within_noise") ? t("Lower times and higher rates or scores are better. Changes within noise are too small to call reliably. Repeat the test to check that a change holds up.") : t("Lower times and higher rates or scores are better. Repeat the test to check that a change holds up.")}
      </p>
    </div>
  );
}
