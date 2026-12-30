import { t } from "../lib/i18n";
import { Fragment, useEffect, useState } from "react";
import type { PageId } from "../App";
import { api, autoValue, type EngineInstall, type BenchResult, type Profile, ENGINE_NAMES } from "../lib/api";
import { useEngineStatus } from "../lib/engineStatus";
import { errorText, modelName, tps, date } from "../lib/format";
import { gib, gibFromMb, rigParts } from "../lib/rig";
import { chatDecode, markClass, markLabel, slotsOf, timings } from "../lib/timing";
import { modelIntent, useGoTo } from "../lib/nav";
import { tokensText } from "../components/bench/context";
import { ChangePlans } from "../components/bench/ChangePlans";
import { ThinkingCell } from "../components/bench/Thinking";
import { MarkNote, TimingKey } from "../components/bench/TimingKey";
import { ToBest } from "../components/bench/ToBest";
import EngineIcon from "../components/EngineIcon";
import AnvilFeed from "../components/AnvilFeed";
import { engineMeta } from "../components/engineMeta";
import { GettingStarted, engineReady } from "../components/help/GettingStarted";
import { useExperience } from "../lib/experience";
import { firstLocalChat, recommendEngine } from "../lib/recommend";
import { Badge, Button, Chip, EmptyState, Notice, PageHeader, ProgressBar, Section, Skeleton, Stat, TableWrap, type Tone } from "../components/ui";

const VERDICT_TONE: Record<string, Tone> = { valid: "ok", noisy: "warn", invalid: "bad" };
const LATEST = 5;

/** A cell whose value Anvil does not know, with the reason on hover. */
function Unknown({ why }: { why: string }) {
  return <span className="subtle" title={why}>n/a</span>;
}

export default function Home({ onNavigate }: { onNavigate: (p: PageId) => void }) {
  // The shared engine state: the same answer as the Dashboard, Engines and the status bar.
  const shared = useEngineStatus();
  const goTo = useGoTo();
  const engines = shared.detected ?? [];
  const enginesLoaded = shared.detected !== null;
  // Hardware and started engines come from the shared store (no second detection).
  const hardware = shared.hardware;
  const started = shared.started;
  const [results, setResults] = useState<BenchResult[] | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [installs, setInstalls] = useState<EngineInstall[] | null>(null);
  const { level, ready: levelReady } = useExperience();
  // While "Get started" shows, its current step holds the page's one primary button.
  const [planning, setPlanning] = useState(false);
  const [guiding, setGuiding] = useState(false);
  const loadInstalls = () => api.enginesInstalled().then((l) => setInstalls(l ?? [])).catch(() => setInstalls([]));
  useEffect(() => { void loadInstalls(); }, []);

  useEffect(() => {
    let cancelled = false;
    const keep = <T,>(set: (v: T) => void) => (v: T) => { if (!cancelled) set(v); };
    Promise.allSettled([
      api.resultsSummaries().then(keep(setResults)),
      api.profilesList().then(keep(setProfiles)),
    ]).then((all) => {
      const failed = all.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (failed && !cancelled) setError(errorText(failed.reason));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const runningEngines = engines.filter((e) => e.running);
  const marks = timings(results ?? []);
  const gpu = hardware?.gpus.find((g) => g.vendor !== "none") ?? null;
  const ramUsed = hardware ? hardware.ram_total_bytes - hardware.ram_available_bytes : null;

  // One row per loaded model; an engine with nothing loaded still gets its row.
  const rows = runningEngines.flatMap((eng) => {
    const profile = profiles.find((p) => p.name === started.find((s) => s.base_url === eng.base_url)?.profile);
    const loaded = eng.models.filter((m) => m.loaded && !m.embedding);
    return (loaded.length ? loaded : [null]).map((m) => {
      const last = m ? results?.find((r) => r.engine === eng.kind && r.model === m.id) ?? null : null;
      return { eng, m, slots: autoValue(profile?.parallel), last };
    });
  });

  const rig = hardware ? rigParts(hardware) : null;
  // The header's main button is the next thing this machine needs, not always a benchmark.
  const hasEngine = installs ? engineReady(installs, engines) : true;
  const local = firstLocalChat(runningEngines);
  const benchmark = level !== "new" && rows.some(({ m }) => m && !m.remote);
  const advice = hardware && installs ? recommendEngine(hardware, installs, engines) : null;
  // The triad's key sits once, beside the first table that carries a mark.
  const runningMarked = rows.some(({ last }) => !!(last && marks.get(last.id)?.mark));
  const latestMarked = (results ?? []).slice(0, LATEST).some((r) => !!marks.get(r.id)?.mark);

  return (
    <div className="page">
      {planning && <ChangePlans onClose={() => setPlanning(false)} />}
      <PageHeader
        title={
          rig ? (
            <span className="rig">
              {rig.map((part, i) => (
                // Each separator stays with the part after it, so a wrapped line never ends on one.
                <Fragment key={part}>
                  {i > 0 && <><span className="sr-only">,</span> </>}
                  <span className="rig-part">{i > 0 && <span className="rig-sep" aria-hidden="true">·</span>}{part}</span>
                </Fragment>
              ))}
            </span>
          ) : t("This machine")
        }
        actions={
          <>
            {enginesLoaded && !hasEngine && !local && !benchmark ? (
              <Button variant={guiding ? "secondary" : "primary"} icon="engine" onClick={() => onNavigate("engines")}>{t("Install an engine")}</Button>
            ) : (
              <>
                <Button icon="engine" onClick={() => onNavigate("engines")}>{t("Manage engines")}</Button>
                {benchmark ? (
                  <Button variant={guiding ? "secondary" : "primary"} icon="benchmarks" onClick={() => onNavigate("benchmarks")}>{t("Run a benchmark")}</Button>
                ) : local ? (
                  <Button variant={guiding ? "secondary" : "primary"} icon="chat" onClick={() => goTo("chat", modelIntent({ engine_url: local.engine.base_url, model: local.model.id }))}>{t("Open Chat")}</Button>
                ) : (
                  <Button variant={guiding ? "secondary" : "primary"} icon="models" onClick={() => onNavigate("models")}>{t("Choose a model")}</Button>
                )}
              </>
            )}
          </>
        }
      />

      {error && <Notice tone="error">{error}</Notice>}

      {levelReady && level !== "expert" && enginesLoaded && results !== null && (
        <GettingStarted hardware={hardware} engines={engines} installs={installs} onInstalled={() => void loadInstalls()} resultsCount={results.length} onActive={setGuiding} />
      )}

      <div className="grid-tiles" role="group" aria-label={t("Memory and GPU")}>
        <Stat
          label={t("VRAM in use")}
          value={gpu ? (gpu.vram_used_mb != null ? gibFromMb(gpu.vram_used_mb) : <Unknown why={t("The driver does not report VRAM use")} />) : hardware ? "n/a" : <Skeleton width={72} height={24} />}
          unit={gpu ? `/ ${gibFromMb(gpu.vram_total_mb)} GiB` : undefined}
          hint={gpu ? (gpu.vram_used_mb != null ? t("{vram_used_mb} GiB free", { vram_used_mb: gibFromMb(gpu.vram_total_mb - gpu.vram_used_mb) }) : gpu.name) : hardware ? t("No GPU detected") : t("Reading the GPU")}
        >
          {gpu && gpu.vram_used_mb != null && <ProgressBar label={t("GPU memory in use")} value={gpu.vram_used_mb} max={gpu.vram_total_mb} />}
        </Stat>
        <Stat
          label={t("RAM in use")}
          value={hardware && ramUsed != null ? gib(ramUsed) : <Skeleton width={72} height={24} />}
          unit={hardware ? `/ ${gib(hardware.ram_total_bytes)} GiB` : undefined}
          hint={hardware ? t("{ram_available_bytes} GiB free", { ram_available_bytes: gib(hardware.ram_available_bytes) }) : t("Reading memory")}
        >
          {hardware && ramUsed != null && <ProgressBar label={t("Memory in use")} value={ramUsed} max={hardware.ram_total_bytes} />}
        </Stat>
        <Stat
          label={t("GPU load")}
          value={gpu?.utilization_pct != null ? Math.round(gpu.utilization_pct) : hardware ? "n/a" : <Skeleton width={48} height={24} />}
          unit={gpu?.utilization_pct != null ? "%" : undefined}
          hint={gpu ? [gpu.temperature_c != null ? `${Math.round(gpu.temperature_c)} °C` : null, gpu.driver ? t("driver {driver}", { driver: gpu.driver }) : null].filter(Boolean).join(", ") || undefined : undefined}
        >
          {gpu?.utilization_pct != null && <ProgressBar label={t("GPU load")} value={gpu.utilization_pct} max={100} />}
        </Stat>
      </div>

      <Section
        title={t("Running")}
        hint={
          enginesLoaded && runningEngines.length > 0 ? (
            <span className="t-keys">
              <span>{runningEngines.length === 1 ? t("1 engine running") : t("{runningEngines} engines running", { runningEngines: runningEngines.length })}</span>
              {runningMarked && <TimingKey />}
            </span>
          ) : undefined
        }
        actions={<Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => onNavigate("dashboard")}>{t("Dashboard")}</Button>}
      >
        {!enginesLoaded ? (
          <div className="stack" role="status" aria-label={t("Looking for engines")}>
            <Skeleton height={36} />
            <Skeleton height={36} />
          </div>
        ) : rows.length > 0 ? (
          <TableWrap>
            <table className="home-running">
              <thead>
                <tr>
                  <th>{t("Engine")}</th>
                  <th>{t("Model")}</th>
                  <th className="num">{t("Context")}</th>
                  <th className="num">{t("Slots")}</th>
                  <th className="num">{t("Last decode")}{" "}<span className="th-unit">tok/s</span></th>
                  <th className="num">{t("To best")}</th>
                  <th>{t("State")}</th>
                  <th><span className="sr-only">{t("Actions")}</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ eng, m, slots, last }) => {
                  const mark = last ? marks.get(last.id) : undefined;
                  const decode = last ? chatDecode(last) : null;
                  // The last run's conditions sit under the model: its thinking state, and its slots when they differ from now.
                  const lastSlots = last ? slotsOf(last) : null;
                  const pick = m ? modelIntent({ engine_url: eng.base_url, model: m.id }) : null;
                  const engineName = ENGINE_NAMES[eng.kind];
                  return (
                    <tr key={`${eng.base_url}|${m?.id ?? ""}`}>
                      <td>
                        <div className="cell-flex">
                          <EngineIcon {...engineMeta(eng.kind)} name={ENGINE_NAMES[eng.kind]} size={22} />
                          <span className="cell-main">{ENGINE_NAMES[eng.kind]}</span>
                          {eng.version && <Chip>{eng.version}</Chip>}
                        </div>
                      </td>
                      <td className="truncate" style={{ maxWidth: 0, width: "28%" }} title={m ? m.id : undefined}>
                        {m ? <span className="cell-main">{modelName(m.id)}</span> : <span className="subtle">{t("no model loaded")}</span>}
                        {last && (
                          <div className="cell-sub">
                            {t("Thinking")}{" "}<ThinkingCell r={last} />
                            {lastSlots != null && slots != null && lastSlots !== slots && <>{lastSlots === 1 ? <>{" · "}{t("run at 1 slot")}</> : <>{" · "}{t("run at {lastSlots} slots", { lastSlots })}</>}</>}
                          </div>
                        )}
                      </td>
                      <td className="num fig">{m?.context_length ? tokensText(m.context_length) : m ? <Unknown why={t("The server does not report its context length")} /> : null}</td>
                      <td className="num fig">{slots ?? (m ? <Unknown why={t("Started outside Anvil, so its parallel slots are not known")} /> : null)}</td>
                      <td className={`num fig fig-lead ${markClass(mark)}`} title={markLabel(mark)}>{decode != null ? <><span>{tps(decode)}</span><MarkNote t={mark} /></> : m ? <Unknown why={t("No benchmark of this model on this engine yet")} /> : null}</td>
                      <td className="num fig"><ToBest t={mark} /></td>
                      <td>
                        {m ? <Badge tone="ok">{t("Model loaded")}</Badge> : <Badge tone="warn" title={t("The server answers but has no model in memory")}>{t("Server on, no model")}</Badge>}
                      </td>
                      <td className="run-actions">
                        {m && pick && (
                          <div className="run-actions-in">
                            <Button size="sm" icon="chat" aria-label={t("Chat with {id} on {engineName}", { id: modelName(m.id), engineName })} onClick={() => goTo("chat", pick)}>{t("Chat")}</Button>
                            <Button size="sm" icon="benchmarks" aria-label={t("Benchmark {id} on {engineName}", { id: modelName(m.id), engineName })} onClick={() => goTo("benchmarks", pick)}>{t("Benchmark")}</Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        ) : (
          <EmptyState icon="engine" title={t("No engine is running")} compact action={<Button size="sm" icon="play" onClick={() => onNavigate("engines")}>{t("Open Engines")}</Button>}>
            {advice
              ? advice.present
                ? t("Launch {kind} to chat and benchmark.", { kind: ENGINE_NAMES[advice.kind] })
                : gpu
                  ? t("Install {kind} (recommended for your {name}) to chat and benchmark.", { kind: ENGINE_NAMES[advice.kind], name: gpu.name })
                  : t("Install {kind} (recommended for this PC) to chat and benchmark.", { kind: ENGINE_NAMES[advice.kind] })
              : t("Launch an engine to chat and benchmark.")}
          </EmptyState>
        )}
      </Section>

      <Section
        title={t("Latest results")}
        hint={
          latestMarked && !runningMarked ? (
            <span className="t-keys"><TimingKey /></span>
          ) : results && results.length > 0 ? t("{results} saved", { results: results.length }) : undefined
        }
        actions={<>
          <Button size="sm" onClick={() => setPlanning(true)}>{t("Change plans")}</Button>
          <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => onNavigate("benchmarks")}>{t("All results")}</Button>
        </>}
      >
        {results === null ? (
          <div className="stack" role="status" aria-label={t("Loading results")}>
            <Skeleton height={36} />
            <Skeleton height={36} />
          </div>
        ) : results.length === 0 ? (
          <EmptyState icon="benchmarks" title={t("No results yet")} compact action={<Button size="sm" icon="benchmarks" onClick={() => onNavigate("benchmarks")}>{t("Run a benchmark")}</Button>}>
            {t("Each run is saved with its machine, thinking state, slots and a validity verdict.")}
          </EmptyState>
        ) : (
          <TableWrap>
            <table className="home-latest">
              <thead>
                <tr>
                  <th>{t("Model and suite")}</th>
                  <th>{t("Engine")}</th>
                  <th>{t("Thinking")}</th>
                  <th className="num">{t("Slots")}</th>
                  <th className="num">{t("Chat decode")}{" "}<span className="th-unit">tok/s</span></th>
                  <th>{t("Verdict")}</th>
                  <th className="num">{t("Date")}</th>
                </tr>
              </thead>
              <tbody>
                {results.slice(0, LATEST).map((r) => {
                  const mark = marks.get(r.id);
                  const decode = chatDecode(r);
                  const slots = slotsOf(r);
                  return (
                    <tr key={r.id}>
                      <td className="truncate" style={{ maxWidth: 0, width: "26%" }} title={r.model}>
                        <span className="cell-main">{r.model}</span>
                        <div className="cell-sub">{r.suite}{r.run_type && r.run_type !== "suite" ? ` · ${r.run_type}` : ""}</div>
                      </td>
                      <td>
                        <div className="cell-flex">
                          <EngineIcon {...engineMeta(r.engine)} name={ENGINE_NAMES[r.engine]} size={20} />
                          <span>{ENGINE_NAMES[r.engine] ?? r.engine}{r.engine_version ? ` ${r.engine_version}` : ""}</span>
                        </div>
                      </td>
                      <td><ThinkingCell r={r} /></td>
                      <td className="num fig">{slots ?? <Unknown why={t("Not recorded with this result")} />}</td>
                      <td className={`num fig fig-lead ${markClass(mark)}`} title={markLabel(mark)}>{decode != null ? <><span>{tps(decode)}</span><MarkNote t={mark} /></> : ""}</td>
                      <td><Badge tone={VERDICT_TONE[r.validity] ?? "neutral"} title={r.validity_notes.join("; ") || undefined}>{t(r.validity)}</Badge></td>
                      <td className="num fig subtle">{date(r.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
      <AnvilFeed />
    </div>
  );
}
