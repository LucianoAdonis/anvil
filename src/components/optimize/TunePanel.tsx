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

const BUDGETS = [10, 20, 30];

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** The model as a tune report names it: the file name without a split's shard suffix. */
export function reportModel(path: string): string {
  return fileName(path).replace(/-\d{5}-of-\d{5}(\.gguf)$/i, "$1");
}

function TrialRow({ t }: { t: TuneTrial }) {
  const m = t.measures;
  const result =
    t.status === "ok" ? (t.kept ? <Badge tone="ok">{t.axis === "baseline" ? "Starting point" : "Best so far"}</Badge> : t.message?.startsWith("GPU memory nearly full") ? <Badge tone="warn">VRAM nearly full</Badge> : <span className="muted">Slower or within noise</span>)
    : t.status === "does-not-fit" ? <Badge tone="warn">Does not fit</Badge>
    : t.status === "cancelled" ? <span className="muted">Stopped</span>
    : <Badge tone="bad">Failed</Badge>;
  return (
    <tr>
      <td className="fig">{t.index}</td>
      <td>{TUNE_AXIS_LABELS[t.axis]}</td>
      <td className="cell-main">
        {t.description}
        {t.message && <div className="cell-sub">{t.message}</div>}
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
      if (clash && !window.confirm(`A profile named "${clash.name}" already exists. Replace it?`)) return;
      if (clash && clash.name !== profile.name) await api.profileDelete(clash.name);
      await api.profileSave(profile);
      setSaved(profile.name);
      notify({ title: "Profile saved", text: `${profile.name} is on the Profiles page.`, tone: "ok" });
    } catch (e) {
      setError(errorText(e));
    }
  }

  const o = report?.outcome;
  return (
    <Card data-tune-panel aria-label="Tune on this PC">
      <CardHeader title="Tune on this PC" level={3} />
      <p className="small muted" style={{ marginTop: 0 }}>
        Starts llama.cpp with this model once per candidate, measures each for under a minute, and keeps a change only when it wins clearly:
        drafting first, then the GPU and RAM split, batch sizes, KV cache and threads. A model that fits the GPU takes a few minutes; a split one runs up to the time budget. The GPU is busy until it ends, so stop other engines first.
      </p>
      <div className="card-foot">
        <Select label="Time budget" value={minutes} disabled={running} onChange={(e) => setMinutes(Number(e.target.value))}>
          {BUDGETS.map((m) => <option key={m} value={m}>{m} minutes</option>)}
        </Select>
        <span className="spacer" />
        {running
          ? <Button icon="stop" onClick={() => { if (job !== null) void api.jobCancel(job); }}>Stop</Button>
          : <Button variant="primary" icon="gauge" onClick={() => void start()}>{report ? "Tune again" : "Start tuning"}</Button>}
      </div>
      {error && <div style={{ marginTop: 12 }}><Notice tone="error">{error}</Notice></div>}
      {(trials.length > 0 || current) && (
        <div style={{ marginTop: 12 }}>
          <TableWrap>
            <table aria-label="Tune trials">
              <thead>
                <tr><th>#</th><th>Trying</th><th>Settings</th><th>Decode tok/s</th><th>Prompt tok/s</th><th>4 at once</th><th>Drafts kept</th><th>VRAM</th><th>Load</th><th>Result</th></tr>
              </thead>
              <tbody>
                {trials.map((t) => <TrialRow key={t.index} t={t} />)}
                {current && (
                  <tr>
                    <td className="fig">{current.index}</td>
                    <td>{TUNE_AXIS_LABELS[current.axis]}</td>
                    <td className="cell-main">{current.description}</td>
                    <td colSpan={7} className="muted">Running...</td>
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
              ? <>Best: <strong>{report!.trials.find((t) => t.kept && JSON.stringify(t.settings) === JSON.stringify(o.best))?.description ?? "see the table"}</strong>, {num(o.speedup ?? 1, undefined, 2)}x the Optimizer's pick (measured on this PC, {report!.trials.length} trials in {num(report!.minutes, undefined, 0)} min).</>
              : <>The Optimizer's pick stays: nothing beat it clearly.</>}
            {o.note && <div className="small muted">{o.note}</div>}
            {o.best.kv && report!.trials[0]?.settings.kv !== o.best.kv && <div className="small muted">The KV cache is quantized: run a quality check on the saved profile to confirm answers stay good.</div>}
          </Notice>
          <div className="card-foot">
            <TextInput label="Profile name" value={name} onChange={(e) => setName(e.target.value)} />
            <span className="spacer" />
            <Button variant={o.improved ? "primary" : undefined} icon="plus" onClick={() => void save()}>Save as profile</Button>
          </div>
          {saved && <Notice tone="success">Saved as profile <strong>{saved}</strong>.</Notice>}
        </div>
      )}
    </Card>
  );
}
