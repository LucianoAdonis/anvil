import { useEffect, useState } from "react";
import {
  api,
  tuneApi,
  TUNE_AXIS_LABELS,
  type JobDoneEvent,
  type JobProgressEvent,
  type OptimizeGoal,
  type Profile,
  type TuneCandidate,
  type TuneProgress,
  type TuneReport,
  type TuneTrial,
} from "../../lib/api";
import { errorText, num } from "../../lib/format";
import { useTauriEvent } from "../../lib/useTauriEvent";
import { Badge, Button, Card, CardHeader, Notice, Select, TableWrap, TextInput, useToast } from "../ui";
import { rich, t } from "../../lib/i18n";

const BUDGETS = [10, 20, 30];

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** The model as a tune report names it: the file name without a split's shard suffix. */
export function reportModel(path: string): string {
  return fileName(path).replace(/-\d{5}-of-\d{5}(\.gguf)$/i, "$1");
}

function TrialRow({ t: item }: { t: TuneTrial }) {
  const m = item.measures;
  const result =
    item.status === "ok" ? (item.kept ? <Badge tone="ok">{item.axis === "baseline" ? t("Starting point") : t("Best so far")}</Badge> : item.message?.startsWith("GPU memory nearly full") ? <Badge tone="warn">{t("VRAM nearly full")}</Badge> : <span className="muted">{t("Slower or within noise")}</span>)
    : item.status === "does-not-fit" ? <Badge tone="warn">{t("Does not fit")}</Badge>
    : item.status === "cancelled" ? <span className="muted">{t("Stopped")}</span>
    : <Badge tone="bad">{t("Failed")}</Badge>;
  return (
    <tr>
      <td className="fig">{item.index}</td>
      <td>{t(TUNE_AXIS_LABELS[item.axis])}</td>
      <td className="cell-main">
        {item.description}
        {item.message && <div className="cell-sub">{item.message}</div>}
      </td>
      <td className="fig">{m ? num(m.decode_tps, undefined, 1) : "-"}</td>
      <td className="fig">{m ? num(m.prompt_tps, undefined, 0) : "-"}</td>
      <td className="fig">{m?.parallel_tps != null ? num(m.parallel_tps, undefined, 1) : "-"}</td>
      <td className="fig">{m?.draft_acceptance != null ? `${Math.round(m.draft_acceptance * 100)}%` : "-"}</td>
      <td className="fig">{m?.vram_peak_mb != null ? `${num(m.vram_peak_mb / 1024, undefined, 1)} GB` : "-"}</td>
      <td className="fig">{m ? `${Math.round(m.load_s)} s` : "-"}</td>
      <td>{result}</td>
    </tr>
  );
}

/**
 * "Tune on this PC": runs the tuner (docs/TUNER.md) from the Optimizer's pick for a llama.cpp
 * model file, shows each trial as it finishes, and saves the winner as a profile.
 */
export function TunePanel({ goal, modelPath, base, draftModel, context, agents, defaultName }: {
  goal: OptimizeGoal;
  modelPath: string;
  base: Profile;
  draftModel: string | null;
  context: number | null;
  agents: number | null;
  defaultName: string;
}) {
  const notify = useToast();
  const [minutes, setMinutes] = useState(20);
  const [job, setJob] = useState<number | null>(null);
  const [current, setCurrent] = useState<TuneCandidate | null>(null);
  const [trials, setTrials] = useState<TuneTrial[]>([]);
  const [report, setReport] = useState<TuneReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(`${defaultName}-tuned`);
  const [saved, setSaved] = useState<string | null>(null);
  const running = job !== null;

  // The last tune of this file for this goal, so a finished tune is still there after a visit elsewhere.
  useEffect(() => {
    let live = true;
    setReport(null);
    setTrials([]);
    tuneApi.list().then((all) => {
      if (!live) return;
      const last = all.find((r) => r.model === reportModel(modelPath) && r.goal === goal);
      if (last) {
        setReport(last);
        setTrials(last.trials);
      }
    }).catch(() => { /* no saved tunes: nothing to show */ });
    return () => { live = false; };
  }, [modelPath, goal]);

  useTauriEvent(running ? api.onJobProgress<unknown> : null, (e: JobProgressEvent<unknown>) => {
    if (e.job !== job || e.kind !== "tune") return;
    const p = e.data as TuneProgress;
    if (p.kind === "starting") setCurrent(p.candidate);
    else {
      setCurrent(null);
      setTrials((list) => [...list, p.trial]);
    }
  }, [running]);

  useTauriEvent(running ? api.onJobDone : null, (e: JobDoneEvent) => {
    if (e.job !== job) return;
    setJob(null);
    setCurrent(null);
    if (!e.ok) {
      setError(e.message);
      return;
    }
    tuneApi.list().then((all) => {
      const r = all.find((x) => x.id === e.value) ?? null;
      setReport(r);
      if (r) setTrials(r.trials);
    }).catch((err) => setError(errorText(err)));
  }, [running]);

  async function start() {
    setError(null);
    setSaved(null);
    setReport(null);
    setTrials([]);
    try {
      const id = await tuneApi.run({ goal, model_path: modelPath, profile: base, draft_model: draftModel, context, agents, max_trials: null, minutes });
      setJob(id);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function save() {
    if (!report) return;
    const profile = { ...report.profile, name: name.trim() || `${defaultName}-tuned` };
    try {
      const problems = await api.profileValidate(profile);
      if (problems.length) {
        setError(problems.join("; "));
        return;
      }
      const clash = (await api.profilesList()).find((p) => p.name.toLowerCase() === profile.name.toLowerCase());
      if (clash && !window.confirm(t("A profile named \"{name}\" already exists. Replace it?", { name: clash.name }))) return;
      if (clash && clash.name !== profile.name) await api.profileDelete(clash.name);
      await api.profileSave(profile);
      setSaved(profile.name);
      notify({ title: t("Profile saved"), text: t("{name} is on the Profiles page.", { name: profile.name }), tone: "ok" });
    } catch (e) {
      setError(errorText(e));
    }
  }

  const o = report?.outcome;
  return (
    <Card data-tune-panel aria-label={t("Tune on this PC")}>
      <CardHeader title={t("Tune on this PC")} level={3} />
      <p className="small muted" style={{ marginTop: 0 }}>
        {t("Starts llama.cpp with this model once per candidate, measures each for under a minute, and keeps a change only when it wins clearly: drafting first, then the GPU and RAM split, batch sizes, KV cache and threads. A model that fits the GPU takes a few minutes; a split one runs up to the time budget. The GPU is busy until it ends, so stop other engines first.")}
      </p>
      <div className="card-foot">
        <Select label={t("Time budget")} value={minutes} disabled={running} onChange={(e) => setMinutes(Number(e.target.value))}>
          {BUDGETS.map((m) => <option key={m} value={m}>{t("{m} minutes", { m })}</option>)}
        </Select>
        <span className="spacer" />
        {running
          ? <Button icon="stop" onClick={() => { if (job !== null) void api.jobCancel(job); }}>{t("Stop")}</Button>
          : <Button variant="primary" icon="gauge" onClick={() => void start()}>{report ? t("Tune again") : t("Start tuning")}</Button>}
      </div>
      {error && <div style={{ marginTop: 12 }}><Notice tone="error">{error}</Notice></div>}
      {(trials.length > 0 || current) && (
        <div style={{ marginTop: 12 }}>
          <TableWrap>
            <table aria-label={t("Tune trials")}>
              <thead>
                <tr><th>#</th><th>{t("Trying")}</th><th>{t("Settings")}</th><th>{t("Decode tok/s")}</th><th>{t("Prompt tok/s")}</th><th>{t("4 at once")}</th><th>{t("Drafts kept")}</th><th>VRAM</th><th>{t("Load")}</th><th>{t("Result")}</th></tr>
              </thead>
              <tbody>
                {trials.map((item) => <TrialRow key={item.index} t={item} />)}
                {current && (
                  <tr>
                    <td className="fig">{current.index}</td>
                    <td>{t(TUNE_AXIS_LABELS[current.axis])}</td>
                    <td className="cell-main">{current.description}</td>
                    <td colSpan={7} className="muted">{t("Running...")}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
      {o && !running && (
        <div className="stack" style={{ marginTop: 12 }}>
          <Notice tone={o.improved ? "success" : "info"}>
            {o.improved
              ? <>{rich("Best: {description}, {speedup}x the Optimizer's pick (measured on this PC, {n} trials in {minutes} min).", { description: <strong>{report!.trials.find((item) => item.kept && JSON.stringify(item.settings) === JSON.stringify(o.best))?.description ?? t("see the table")}</strong>, speedup: num(o.speedup ?? 1, undefined, 2), n: report!.trials.length, minutes: num(report!.minutes, undefined, 0) })}</>
              : <>{t("The Optimizer's pick stays: nothing beat it clearly.")}</>}
            {o.note && <div className="small muted">{o.note}</div>}
            {o.best.kv && report!.trials[0]?.settings.kv !== o.best.kv && <div className="small muted">{t("The KV cache is quantized: run a quality check on the saved profile to confirm answers stay good.")}</div>}
          </Notice>
          <div className="card-foot">
            <TextInput label={t("Profile name")} value={name} onChange={(e) => setName(e.target.value)} />
            <span className="spacer" />
            <Button variant={o.improved ? "primary" : undefined} icon="plus" onClick={() => void save()}>{t("Save as profile")}</Button>
          </div>
          {saved && <Notice tone="success">{rich("Saved as profile {saved}.", { saved: <strong>{saved}</strong> })}</Notice>}
        </div>
      )}
    </Card>
  );
}
