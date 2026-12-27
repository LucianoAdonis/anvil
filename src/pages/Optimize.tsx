import { useEffect, useMemo, useRef, useState } from "react";
import {
  modelBytes,
  runnableFile,
  type OptimizeRequest,
  api,
  benchApi,
  ENGINE_NAMES,
  GOAL_LABELS,
  optimizeApi,
  type EngineKind,
  type EngineStatus,
  type HardwareInfo,
  type LibraryFile,
  type OptimizeGoal,
  type Recommendation,
} from "../lib/api";
import { bytes, errorText } from "../lib/format";
import { Button, Card, CardHeader, EmptyState, EvidenceTag, Icon, Notice, PageHeader, SegmentedControl, Section, Select, Skeleton, Stat, TableWrap, TextInput, useToast } from "../components/ui";
import { ResponseChecks } from "../components/optimize/ResponseChecks";
import PromptBuilder, { CopyButton } from "./OptimizePrompts";
import { TunePanel } from "../components/optimize/TunePanel";
import { HelpTip } from "../components/help/HelpTip";
import { Tip } from "../components/Tip";
import { tipSlug } from "../lib/tips";
import { useExperience } from "../lib/experience";
import { INTENT_EVENT, takeIntent } from "../lib/intents";
import { parseOptimizeIntent, selectProfileIntent, useGoTo, type OptimizePrefill } from "../lib/nav";

type Tab = "optimizer" | "prompts" | "responses";

/** Kept for callers that import it from here; the tag lives in the UI kit (Provenance). */
export const EvidenceBadge = EvidenceTag;

const GOALS = Object.keys(GOAL_LABELS) as OptimizeGoal[];
const ENGINES: EngineKind[] = ["lmstudio", "llamacpp", "ollama", "strata"];
const CONTEXTS = [8192, 16384, 32768, 65536, 131072, 262144];

/** A library file whose name matches an engine's model id, for the memory estimate. */
export function matchFile(modelId: string, files: LibraryFile[]): LibraryFile | null {
  const norm = (s: string) => s.toLowerCase().replace(/\.gguf$/, "").replace(/[^a-z0-9]/g, "");
  const id = norm(modelId.split("/").pop() ?? modelId);
  if (!id) return null;
  const usable = files.filter(runnableFile);
  return usable.find((f) => norm(f.file_name) === id) ?? usable.find((f) => norm(f.file_name).includes(id) || id.includes(norm(f.file_name))) ?? null;
}

function ctxLabel(n: number): string {
  return `${n / 1024}K`;
}

function Optimizer({ prefill }: { prefill: OptimizePrefill | null }) {
  const notify = useToast();
  const goTo = useGoTo();
  const { isExpert } = useExperience();
  // Opened from a profile, an engine card or a built-in default: those values win over the
  // running engine's, and the page links back to where it came from.
  const prefilled = useRef(prefill);
  const [fromProfile, setFromProfile] = useState<string | null>(prefill?.profile ?? null);
  const [created, setCreated] = useState<string | null>(null);
  const [engines, setEngines] = useState<EngineStatus[] | null>(null);
  const [library, setLibrary] = useState<LibraryFile[]>([]);
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [goal, setGoal] = useState<OptimizeGoal>(prefill?.goal ?? "chat");
  const [engine, setEngine] = useState<EngineKind>(prefill?.engine && ENGINES.includes(prefill.engine) ? prefill.engine : "lmstudio");
  const [model, setModel] = useState(prefill?.model ?? "");
  const [fileOverride, setFileOverride] = useState<string | null>(null);
  const picked = useRef(false);
  const [agents, setAgents] = useState(prefill?.agents ?? 4);
  const [context, setContext] = useState<number | null>(prefill?.context && CONTEXTS.includes(prefill.context) ? prefill.context : null);
  const [draft, setDraft] = useState("");
  const [answer, setAnswer] = useState<{ request: OptimizeRequest; rec?: Recommendation; failure?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [profileName, setProfileName] = useState("");
  const [clientTab, setClientTab] = useState(0);

  useEffect(() => {
    api.enginesDetect().then((e) => {
      setEngines(e);
      const first = e.find((x) => x.running && ENGINES.includes(x.kind));
      if (picked.current || prefilled.current?.engine || prefilled.current?.model) return;
      if (first) {
        setEngine(first.kind);
        const m = first.models.find((x) => x.loaded && !x.embedding) ?? first.models.find((x) => !x.embedding);
        if (m) setModel(m.id);
      }
    }).catch(() => setEngines([]));
    api.libraryScan().then(setLibrary).catch(() => setLibrary([]));
    api.hardware().then(setHardware).catch(() => setHardware(null));
  }, []);

  const running = useMemo(() => (engines ?? []).find((e) => e.running && e.kind === engine) ?? null, [engines, engine]);
  const models = useMemo(() => {
    const ids = (running?.models ?? []).filter((m) => !m.embedding).map((m) => m.id);
    return [...new Set(ids)];
  }, [running]);
  const files = useMemo(() => library.filter(runnableFile), [library]);

  // A manual file (including "No file") belongs to this model only.
  const modelPath = fileOverride ?? (model ? matchFile(model, files)?.path : null) ?? "";
  const many = goal === "subagents" || goal === "extraction";
  const request = useMemo<OptimizeRequest | null>(() => {
    const id = model.trim() || (modelPath.split(/[\\/]/).pop() ?? "").replace(/\.gguf$/i, "");
    if (engines === null || !id) return null;
    return {
      goal, engine, model: id, model_path: modelPath || null, agents: many ? agents : null,
      context, draft_model: draft || null, base_url: running?.base_url ?? null,
    };
  }, [engines, goal, engine, model, modelPath, many, agents, context, draft, running]);

  // Hide the previous numbers and actions in the same render as an input change,
  // including the debounce interval and failures. Only a matching reply can be used.
  const current = answer?.request === request ? answer : null;
  const rec = current?.rec;
  const busy = engines === null || (!!request && !current);
  useEffect(() => {
    setError(null);
    if (!request) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      optimizeApi.setup(request)
        .then((r) => {
          if (cancelled) return;
          setAnswer({ request, rec: r });
          setProfileName(r.profile.name);
          setClientTab(0);
        })
        .catch((e) => { if (!cancelled) setAnswer({ request, failure: errorText(e) }); });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [request]);

  async function createProfile() {
    if (!rec) return;
    const profile = { ...rec.profile, name: profileName.trim() || rec.profile.name };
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
      setCreated(profile.name);
      notify({ title: "Profile created", text: `${profile.name} is on the Profiles page.`, tone: "ok" });
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function verify() {
    if (!rec || !running) return;
    try {
      await benchApi.runTyped({
        run_type: "multi-agent",
        base_url: running.base_url,
        model: model || rec.profile.model,
        api_key: null,
        engine: running.kind,
        engine_version: running.version,
        profile: { ...rec.profile, name: profileName.trim() || rec.profile.name },
        thinking: null,
        suite: null,
        levels: rec.verify_levels,
        agent_turns: null,
        label: `Optimize: ${GOAL_LABELS[rec.goal]}, ${rec.slots} slot${rec.slots === 1 ? "" : "s"}`,
        gpu_sampling: true,
      });
      notify({ title: "Multi-agent run started", text: `Levels ${rec.verify_levels.join(", ")}. Follow it on the Benchmarks page.`, tone: "info" });
    } catch (e) {
      setError(errorText(e));
    }
  }

  const vram = hardware ? Math.max(0, ...hardware.gpus.map((g) => g.vram_total_mb)) * 1_048_576 : 0;
  const client = rec?.clients[clientTab] ?? null;

  return (
    <>
    {fromProfile && (
      <div style={{ marginBottom: 16 }}>
        <Notice>
          <span className="row" style={{ gap: 8 }}>
            Opened from profile <strong>{fromProfile}</strong> with its engine, model and context.
            <Button size="sm" variant="ghost" icon="profiles" onClick={() => goTo("profiles", selectProfileIntent(fromProfile))}>Back to {fromProfile}</Button>
            <button type="button" className="link-button small" onClick={() => setFromProfile(null)}>Dismiss</button>
          </span>
        </Notice>
      </div>
    )}
    <div className="split-left">
      <Card className="sticky-panel" aria-label="Optimizer inputs">
        <CardHeader title="Your setup" level={2} actions={
          <span className="small muted" role="status">
            {busy ? "Updating estimate…" : rec ? `${GOAL_LABELS[rec.goal]} · ${rec.slots} ${rec.slots === 1 ? "slot" : "slots"}` : null}
          </span>
        } />
        <div className="stack optimizer-fields">
          <Select label="Goal" value={goal} onChange={(e) => setGoal(e.target.value as OptimizeGoal)}>
            {GOALS.map((g) => <option key={g} value={g}>{GOAL_LABELS[g]}</option>)}
          </Select>
          <Select label="Engine" help={<HelpTip term="engine" />} value={engine} onChange={(e) => {
            picked.current = true;
            setEngine(e.target.value as EngineKind);
          }} hint={running ? `Running at ${running.base_url}` : "Not running: recommendations still work"}>
            {ENGINES.map((k) => <option key={k} value={k}>{ENGINE_NAMES[k]}</option>)}
          </Select>
          <Select label="Model" value={model} onChange={(e) => {
            picked.current = true;
            setModel(e.target.value);
            setFileOverride(null);
          }} hint="What the engine lists; client configs use this id">
            <option value="">Choose a model</option>
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
            {model && !models.includes(model) && <option value={model}>{model}</option>}
            {files.filter((f) => !models.includes(f.file_name.replace(/\.gguf$/i, ""))).map((f) => (
              <option key={f.path} value={f.file_name.replace(/\.gguf$/i, "")}>{f.file_name} (library)</option>
            ))}
          </Select>
          <Select label="Model file" help={<HelpTip term="gguf" />} value={modelPath} onChange={(e) => { picked.current = true; setFileOverride(e.target.value); }} hint="Its header drives the memory estimate">
            <option value="">No file (no estimate)</option>
            {files.map((f) => <option key={f.path} value={f.path}>{f.file_name} ({bytes(modelBytes(f))})</option>)}
          </Select>
          {many && (
            <TextInput
              label={goal === "subagents" ? "Agents at once" : "Requests at once"}
              type="number"
              min={1}
              max={16}
              value={agents}
              onChange={(e) => setAgents(Math.min(16, Math.max(1, Number(e.target.value) || 1)))}
            />
          )}
          <Select label="Context per slot" help={<HelpTip term="context" />} value={context ?? ""} onChange={(e) => setContext(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Recommended for the goal</option>
            {CONTEXTS.map((c) => <option key={c} value={c}>{ctxLabel(c)}</option>)}
          </Select>
          <Select label="Draft model" help={<HelpTip term="speculative" />} value={draft} onChange={(e) => setDraft(e.target.value)} hint="Optional, for speculative decoding on llama.cpp">
            <option value="">None</option>
            {files.map((f) => <option key={f.path} value={f.path}>{f.file_name}</option>)}
          </Select>
        </div>
      </Card>

      <div className="stack-lg" aria-live="polite">
        {error && <Notice tone="error">{error}</Notice>}
        {current?.failure && <Notice tone="error">Could not update the estimate. {current.failure}</Notice>}
        {!rec && !busy && !current?.failure && (
          <EmptyState icon="gauge" title="Pick a model">
            Choose a model the engine lists, or a GGUF file from the library, to get settings for your goal.
          </EmptyState>
        )}
        {!rec && busy && <Skeleton height={220} />}
        {rec && (
          <>
            <div className="grid-tiles">
              <Stat label="Parallel slots" value={rec.slots} hint={isExpert ? undefined : rec.slots === 1 ? "one request at a time" : `${rec.slots} requests at once`} />
              <Stat label="Context per slot" value={ctxLabel(rec.context_per_slot)} hint={`${ctxLabel(rec.total_context)} in total`} />
              <Stat label="KV cache" value={rec.kv_cache} hint={rec.kv_per_slot_bytes != null ? `${bytes(rec.kv_per_slot_bytes)} per slot` : "no header to size it"} />
              <Stat
                label="Expected VRAM"
                value={rec.fit ? bytes(rec.fit.total_bytes) : "n/a"}
                tone={!rec.fit ? undefined : rec.fit.verdict === "fits_vram" ? "ok" : rec.fit.verdict === "partial_offload" ? "warn" : "bad"}
                hint={rec.fit ? `${rec.fit.verdict === "fits_vram" ? "fits" : rec.fit.verdict === "partial_offload" ? "spills to RAM" : "does not fit"}${vram ? ` in ${bytes(vram)}` : ""} (estimate)` : "pick the model file"}
              />
            </div>

            {rec.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}

            <Section title="Settings" hint={`${GOAL_LABELS[rec.goal]} on ${ENGINE_NAMES[rec.engine]}`}>
              <TableWrap>
                <table aria-label="Recommended settings">
                  <thead>
                    <tr><th>Setting</th><th>Value</th><th>Why</th><th>Evidence</th></tr>
                  </thead>
                  <tbody>
                    {rec.advice.map((a) => (
                      <tr key={a.id}>
                        <td className="cell-main">{a.label}</td>
                        <td className="fig">{a.value}</td>
                        <td>
                          {a.why}
                          {a.apply && <div className="cell-sub"><Icon name="info" size={12} /> {a.apply}</div>}
                        </td>
                        <td><EvidenceBadge evidence={a.evidence} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </Section>

            {rec.tradeoffs.length > 0 && (
              <Section title="Trade-offs">
                <div className="grid-cards">
                  {rec.tradeoffs.map((t) => (
                    <Card key={t.title}>
                      <div className="row" style={{ marginBottom: 6 }}>
                        <strong>{t.title}</strong>
                        <span className="spacer" />
                        <EvidenceBadge evidence={t.evidence} />
                      </div>
                      <div className="small muted">{t.text}</div>
                    </Card>
                  ))}
                </div>
              </Section>
            )}

            <Section title="Apply it">
              <Card>
                {rec.launch.length > 0 && (
                  <>
                    <div className="row" style={{ marginBottom: 8 }}>
                      <span className="small muted">Starts the engine with these settings</span>
                      <span className="spacer" />
                      <CopyButton text={rec.launch.join("\n")} />
                    </div>
                    <pre className="console" tabIndex={0} role="region" aria-label="Launch command">{rec.launch.join("\n")}</pre>
                  </>
                )}
                <div className="card-foot">
                  <TextInput label="Profile name" value={profileName} onChange={(e) => setProfileName(e.target.value)} />
                  <span className="spacer" />
                  <Button variant="primary" icon="plus" onClick={() => void createProfile()}>Create profile</Button>
                  <Button
                    icon="benchmarks"
                    disabled={!running}
                    title={running ? undefined : `Start ${ENGINE_NAMES[engine]} first`}
                    onClick={() => void verify()}
                  >
                    Verify with the multi-agent benchmark
                  </Button>
                </div>
                {created && (
                  <div style={{ marginTop: 12 }}>
                    <Notice tone="success">
                      <span className="row" style={{ gap: 8 }}>
                        Saved as profile <strong>{created}</strong>.
                        <Button size="sm" icon="profiles" onClick={() => goTo("profiles", selectProfileIntent(created))}>Open {created}</Button>
                      </span>
                    </Notice>
                  </div>
                )}
                <div className="small muted" style={{ marginTop: 8 }}>
                  The benchmark runs {rec.verify_levels.join(", ")} agent{rec.verify_levels.length === 1 && rec.verify_levels[0] === 1 ? "" : "s"} against the running engine; load the model with this profile first so the slots match.
                </div>
              </Card>
            </Section>

            {rec.engine === "llamacpp" && (
              <Section title="Check it with real runs" hint="Measured, not estimated">
                {modelPath
                  ? <TunePanel
                      goal={rec.goal}
                      modelPath={modelPath}
                      base={{ ...rec.profile, name: profileName.trim() || rec.profile.name }}
                      draftModel={draft || null}
                      context={context}
                      agents={many ? agents : null}
                      defaultName={profileName.trim() || rec.profile.name}
                    />
                  : <Notice>Pick the model file to tune these settings with real runs on this PC.</Notice>}
              </Section>
            )}

            {rec.clients.length > 0 && client && (
              <Section title="Client configs" hint="Same endpoint, same model">
                <SegmentedControl
                  label="Client"
                  value={String(clientTab)}
                  onChange={(id) => setClientTab(Number(id))}
                  options={rec.clients.map((c, i) => ({ id: String(i), label: c.title }))}
                />
                <div className="stack" style={{ marginTop: 12 }}>
                  {client.notes.slice(0, 2).map((n) => <Tip key={n} id={`optimize:client:${tipSlug(n)}`} title={n.length > 90 ? `${n.slice(0, 88)}...` : n}>{n}</Tip>)}
                  {client.files.filter((f) => !["bash", "powershell"].includes(f.language)).map((f) => (
                    <div className="card code-file" key={f.path_hint} aria-label={`File ${f.path_hint}`}>
                      <div className="code-head">
                        <Icon name="file" size={15} />
                        <code className="mono">{f.path_hint}</code>
                        <span className="spacer" />
                        <CopyButton text={f.content} />
                      </div>
                      <pre className="console" tabIndex={0} role="region" aria-label={`Contents of ${f.path_hint}`}>{f.content}</pre>
                    </div>
                  ))}
                </div>
              </Section>
            )}
          </>
        )}
      </div>
    </div>
    </>
  );
}

export default function Optimize() {
  const [tab, setTab] = useState<Tab>("optimizer");
  // A prefill from another page (src/lib/nav.ts). A new one remounts the optimizer with it.
  const [prefill, setPrefill] = useState<{ key: number; value: OptimizePrefill | null }>({ key: 0, value: null });
  useEffect(() => {
    const on = () => {
      const v = parseOptimizeIntent(takeIntent("optimize"));
      if (v) {
        setTab("optimizer");
        setPrefill((p) => ({ key: p.key + 1, value: v }));
      }
    };
    on();
    window.addEventListener(INTENT_EVENT, on);
    return () => window.removeEventListener(INTENT_EVENT, on);
  }, []);
  return (
    <div className="page">
      <PageHeader
        title="Optimize"
        description="Plan engine settings, build a prompt or check replies locally."
        actions={
          <SegmentedControl<Tab>
            label="Optimize views"
            value={tab}
            onChange={setTab}
            options={[
              { id: "optimizer", label: "Optimizer", icon: "gauge" },
              { id: "prompts", label: "Prompt builder", icon: "sparkles" },
              { id: "responses", label: "Response checks", icon: "check" },
            ]}
          />
        }
      />
      {tab === "optimizer" ? <Optimizer key={prefill.key} prefill={prefill.value} /> : tab === "prompts" ? <PromptBuilder /> : null}
      <ResponseChecks active={tab === "responses"} />
    </div>
  );
}
