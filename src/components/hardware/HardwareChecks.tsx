import { useEffect, useMemo, useRef, useState } from "react";
import { api, type CheckMetric, type HardwareReading, type HardwareReview, type ResourceReport, type ResourceSample } from "../../lib/api";
import { Button, Card, CardHeader, Field, Notice } from "../ui";
import { CheckReport, Programs } from "./CheckReport";
import "./checks.css";
import { msg, t } from "../../lib/i18n";

const INPUTS = [
  ["ram", msg("Minimum RAM available (GiB)")],
  ["vram", msg("Minimum free VRAM (GiB)")],
  ["load", msg("Maximum GPU load (%)")],
  ["temperature", msg("Maximum GPU temperature (°C)")],
  ["cpu", msg("Maximum CPU activity (cores)")],
] as const;
const SWITCHES = [
  ["heavy", msg("No high-impact programs")],
  ["battery", msg("Require AC power")],
  ["saver", msg("Require energy saving off")],
] as const;

type Draft = Partial<Record<CheckMetric, string>>;
type TimedSample = { time: string; snapshot: ResourceSample };
type Evaluation = { query: HardwareReview; report: ResourceReport | null };

function fieldError(draft: Draft) {
  return INPUTS.find(([key]) => {
    const text = draft[key]?.trim();
    if (!text) return false;
    const n = Number(text);
    return !/^(?:\d+\.?\d*|\.\d+)$/.test(text) || !Number.isFinite(n) || (key === "load" && n > 100);
  });
}

function Limits({ draft, hasGpu, change }: { draft: Draft; hasGpu: boolean; change: (next: Draft) => void }) {
  const bad = fieldError(draft);
  return (
    <details>
      <summary>{t("Set limits")}</summary>
      <div className="stack">
        <p className="small muted">
          {t("Choose limits for your own benchmark. Each applies to every reading, using unrounded values. Blank fields are ignored. CPU activity and high-impact checks need the background program scan.")}
        </p>
        <div className="check-limits">
          {INPUTS.map(([key, label]) => (
            (hasGpu || key === "ram" || key === "cpu") && (
              <Field key={key} label={label}>
                <input inputMode="decimal" placeholder={t("No limit")} value={draft[key] ?? ""} aria-invalid={bad?.[0] === key}
                  onChange={(e) => change({ ...draft, [key]: e.target.value })} />
              </Field>
            )
          ))}
        </div>
        <div className="row">
          {SWITCHES.map(([key, label]) => (
            <label className="check" key={key}>
              <input type="checkbox" checked={draft[key] === "0"} onChange={(e) => change({ ...draft, [key]: e.target.checked ? "0" : "" })} />
              {label}
            </label>
          ))}
          <Button size="sm" variant="ghost" onClick={() => change({})}>{t("Reset limits")}</Button>
        </div>
      </div>
    </details>
  );
}

// The OS may enumerate new or reordered cards. Do not compare different adapters
// under a single label. Identical adapters can only be distinguished by position.
function configuration(r: HardwareReading) {
  return JSON.stringify([r.cards, r.snapshot.ram_mib, r.snapshot.adapters.map((g) => [g.vendor, g.total_mib, g.shared])]);
}

export default function HardwareChecks() {
  const [inspect, setInspect] = useState(false);
  const [reading, setReading] = useState<HardwareReading | null>(null);
  const [samples, setSamples] = useState<TimedSample[]>([]);
  const [reference, pin] = useState(0);
  const [historyOpen, showHistory] = useState(false);
  const [draft, setDraft] = useState<Draft>({});
  const [gpu, setGpu] = useState(0);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [failed, setFailed] = useState(false);
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [retry, setRetry] = useState(0);

  function reset() {
    pin(0);
    setGpu(0);
    setDraft({});
    showHistory(false);
    setEvaluation(null);
    setFailed(false);
  }

  async function take() {
    if (pending.current || samples.length >= 12) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const next = await api.hardwareReading(inspect);
      const different = !!reading && configuration(reading) !== configuration(next);
      setChanged(different);
      if (different) return;
      setSamples([...samples, { time: new Date().toLocaleTimeString(), snapshot: next.snapshot }]);
      setReading(next);
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function clear() {
    if (pending.current || !window.confirm(t("Clear these local readings and limits?"))) return;
    reset();
    setChanged(false);
    setInspect(false);
    setReading(null);
    setSamples([]);
  }

  const bad = fieldError(draft);
  const adapter = reading?.snapshot.adapters[gpu];
  const card = adapter ? gpu : null;
  const query = useMemo<HardwareReview | null>(() => {
    if (!samples.length || bad) return null;
    const limits = Object.fromEntries(Object.entries(draft).filter(([, v]) => v?.trim()).map(([k, v]) => [k, Number(v)]));
    return { samples: samples.map((s) => s.snapshot), reference, card, limits };
  }, [samples, bad, draft, reference, card]);

  useEffect(() => {
    if (!query) return;
    let active = true;
    api.hardwareReview(query)
      .then((report) => { if (active) setEvaluation({ query, report }); })
      .catch(() => { if (active) setEvaluation({ query, report: null }); });
    return () => { active = false; };
  }, [query, retry]);
  const report = evaluation?.query === query ? evaluation.report : undefined;

  return (
    <Card as="section" aria-label={t("Benchmark conditions")} className="hardware-checks">
      <CardHeader level={2} title={t("Benchmark conditions")} actions={
        <div className="row">
          {reading && <Button variant="ghost" disabled={busy} onClick={clear}>{t("Clear readings")}</Button>}
          <Button icon="refresh" loading={busy} disabled={samples.length >= 12} onClick={take}>{t("Take reading")}</Button>
        </div>
      } />
      <div className="stack">
        <p className="small muted">
          {t("Take up to 12 readings before and after a test. Anvil checks locally when asked and keeps the series in memory until you leave Hardware. These are snapshots. Memory in use can include your model.")}
        </p>
        <label className="check">
          <input type="checkbox" checked={inspect} disabled={busy} onChange={(e) => setInspect(e.target.checked)} />
          {t("Include background programs")}
        </label>
        {inspect && <p className="small muted">{t("Samples running programs for about a second. Names appear here only. Nothing is stopped.")}</p>}
        {busy && <p className="small muted" role="status">{t("Checking this machine. Previous readings stay visible until the check finishes.")}</p>}
        {failed && <Notice tone="error">
          {reading ? t("The local check failed. The table still shows the last successful reading.") : t("The local check failed. Try taking a new reading.")}
        </Notice>}
        {changed && <Notice tone="warn">{t("The memory or GPU configuration changed. This reading was left out. Check again or copy the previous report before clearing this series.")}</Notice>}
        {samples.length >= 12 && <Notice>{t("All 12 readings are in use. Review or copy the report before clearing them to start another series.")}</Notice>}
        {reading && (
          <>
            {adapter && (
              <Field label={t("Adapter to check")} hint={t("Limits apply to one GPU at a time. Identical cards use the order reported by the system.")}>
                <select value={gpu} onChange={(e) => setGpu(Number(e.target.value))}>
                  {reading.cards.map((name, i) => {
                    const details = reading.snapshot.adapters[i];
                    const capacity = details?.total_mib ? `${(details.total_mib / 1024).toFixed(1)} GiB` : t("Unknown capacity");
                    return <option key={i} value={i}>{i + 1}{" · "}{name}{" · "}{details?.shared ? t("{capacity} shared", { capacity }) : capacity}</option>;
                  })}
                </select>
              </Field>
            )}
            {adapter?.shared && <Notice>{t("This adapter shares system RAM. Use the available RAM reading. Its GPU allocation cap cannot establish free VRAM.")}</Notice>}
            {adapter && !adapter.shared && adapter.free_mib == null && <Notice>{t("The driver did not report usable free memory. Total GPU capacity alone cannot establish free VRAM.")}</Notice>}
            <Limits draft={draft} hasGpu={!!adapter} change={setDraft} />
            {bad ? (
              <Notice tone="error">{bad[0] === "load" ? t("{bad} needs a number from 0 to 100.", { bad: bad[1] }) : t("{bad} needs a non-negative number.", { bad: bad[1] })}</Notice>
            ) : report === null ? (
              <Notice tone="error">
                {t("Could not analyze these readings.")}{" "}
                <Button size="sm" onClick={() => { setEvaluation(null); setRetry((n) => n + 1); }}>{t("Retry analysis")}</Button>
              </Notice>
            ) : report && query ? (
              <CheckReport report={report} query={query} times={samples.map((s) => s.time)} pin={pin} historyOpen={historyOpen} showHistory={showHistory} />
            ) : <p className="small muted" role="status">{t("Reviewing limits...")}</p>}
            {inspect && reading.snapshot.activity && <Programs findings={reading.findings} />}
          </>
        )}
      </div>
    </Card>
  );
}
