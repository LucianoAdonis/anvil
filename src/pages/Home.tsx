import { Fragment, useEffect, useState } from "react";
import type { PageId } from "../App";
import { api, type HardwareInfo, type BenchResult, type Profile, type StartedEngine, ENGINE_NAMES } from "../lib/api";
import { useEngineStatus } from "../lib/engineStatus";
import { errorText, modelName, tps } from "../lib/format";
import { gib, gibFromMb, rigParts } from "../lib/rig";
import { chatDecode, markClass, markLabel, slotsOf, timings, type Timing } from "../lib/timing";
import { tokensText } from "../components/bench/context";
import { ThinkingCell } from "../components/bench/Thinking";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { Badge, Button, Chip, EmptyState, Notice, PageHeader, ProgressBar, Section, Skeleton, Stat, TableWrap, type Tone } from "../components/ui";

const VERDICT_TONE: Record<string, Tone> = { valid: "ok", noisy: "warn", invalid: "bad" };
const LATEST = 5;

/** A cell whose value Anvil does not know, with the reason on hover. */
function Unknown({ why }: { why: string }) {
  return <span className="subtle" title={why}>n/a</span>;
}

/** The gap to the fastest like-for-like run, in tokens per second; empty when there is no race. */
function ToBest({ t }: { t: Timing | undefined }) {
  if (!t?.mark || t.gap == null) return null;
  if (t.mark === "best") return <span className="t-best">Best</span>;
  return <>{`−${tps(t.gap)}`}</>;
}

export default function Home({ onNavigate }: { onNavigate: (p: PageId) => void }) {
  // The shared engine state: the same answer as the Dashboard, Engines and the status bar.
  const shared = useEngineStatus();
  const engines = shared.detected ?? [];
  const enginesLoaded = shared.detected !== null;
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [results, setResults] = useState<BenchResult[] | null>(null);
  const [started, setStarted] = useState<StartedEngine[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const keep = <T,>(set: (v: T) => void) => (v: T) => { if (!cancelled) set(v); };
    Promise.allSettled([
      api.hardware().then(keep(setHardware)),
      api.resultsList().then(keep(setResults)),
      api.enginesStarted().then(keep(setStarted)),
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
  const anyMarked = [...marks.values()].some((t) => t.mark);
  const gpu = hardware?.gpus.find((g) => g.vendor !== "none") ?? null;
  const ramUsed = hardware ? hardware.ram_total_bytes - hardware.ram_available_bytes : null;

  // One row per loaded model; an engine with nothing loaded still gets its row.
  const rows = runningEngines.flatMap((eng) => {
    const profile = profiles.find((p) => p.name === started.find((s) => s.base_url === eng.base_url)?.profile);
    const loaded = eng.models.filter((m) => m.loaded && !m.embedding);
    return (loaded.length ? loaded : [null]).map((m) => {
      const last = m ? results?.find((r) => r.engine === eng.kind && r.model === m.id) ?? null : null;
      return { eng, m, slots: profile?.parallel ?? null, last };
    });
  });

  const rig = hardware ? rigParts(hardware) : null;

  return (
    <div className="page">
      <PageHeader
        title={
          rig ? (
            <span className="rig">
              {rig.map((part, i) => (
                <Fragment key={part}>
                  {i > 0 && <><span className="sr-only">,</span> <span className="rig-sep" aria-hidden="true">·</span> </>}
                  <span className="rig-part">{part}</span>
                </Fragment>
              ))}
            </span>
          ) : "This machine"
        }
        actions={
          <>
            <Button icon="engine" onClick={() => onNavigate("engines")}>Manage engines</Button>
            <Button variant="primary" icon="benchmarks" onClick={() => onNavigate("benchmarks")}>Run a benchmark</Button>
          </>
        }
      />

      {error && <Notice tone="error">{error}</Notice>}

      <div className="grid-tiles" role="group" aria-label="Memory and GPU">
        <Stat
          label="VRAM in use"
          value={gpu ? (gpu.vram_used_mb != null ? gibFromMb(gpu.vram_used_mb) : <Unknown why="The driver does not report VRAM use" />) : hardware ? "n/a" : <Skeleton width={72} height={24} />}
          unit={gpu ? `/ ${gibFromMb(gpu.vram_total_mb)} GB` : undefined}
          hint={gpu ? (gpu.vram_used_mb != null ? `${gibFromMb(gpu.vram_total_mb - gpu.vram_used_mb)} GB free` : gpu.name) : hardware ? "No GPU detected" : "Reading the GPU"}
        >
          {gpu && gpu.vram_used_mb != null && <ProgressBar label="GPU memory in use" value={gpu.vram_used_mb} max={gpu.vram_total_mb} />}
        </Stat>
        <Stat
          label="RAM in use"
          value={hardware && ramUsed != null ? gib(ramUsed) : <Skeleton width={72} height={24} />}
          unit={hardware ? `/ ${gib(hardware.ram_total_bytes)} GB` : undefined}
          hint={hardware ? `${gib(hardware.ram_available_bytes)} GB free` : "Reading memory"}
        >
          {hardware && ramUsed != null && <ProgressBar label="Memory in use" value={ramUsed} max={hardware.ram_total_bytes} />}
        </Stat>
        <Stat
          label="GPU load"
          value={gpu?.utilization_pct != null ? Math.round(gpu.utilization_pct) : hardware ? "n/a" : <Skeleton width={48} height={24} />}
          unit={gpu?.utilization_pct != null ? "%" : undefined}
          hint={gpu ? [gpu.temperature_c != null ? `${Math.round(gpu.temperature_c)} °C` : null, gpu.driver ? `driver ${gpu.driver}` : null].filter(Boolean).join(", ") || undefined : undefined}
        >
          {gpu?.utilization_pct != null && <ProgressBar label="GPU load" value={gpu.utilization_pct} max={100} />}
        </Stat>
      </div>

      <Section
        title="Running"
        hint={enginesLoaded && runningEngines.length > 0 ? `${runningEngines.length} ${runningEngines.length === 1 ? "engine" : "engines"} running` : undefined}
        actions={<Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => onNavigate("dashboard")}>Dashboard</Button>}
      >
        {!enginesLoaded ? (
          <div className="stack" role="status" aria-label="Looking for engines">
            <Skeleton height={36} />
            <Skeleton height={36} />
          </div>
        ) : rows.length > 0 ? (
          <TableWrap>
            <table className="home-running">
              <thead>
                <tr>
                  <th>Engine</th>
                  <th>Model</th>
                  <th className="num">Context</th>
                  <th className="num">Slots</th>
                  <th className="num">Last decode <span className="th-unit">tok/s</span></th>
                  <th className="num">To best</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ eng, m, slots, last }) => {
                  const t = last ? marks.get(last.id) : undefined;
                  const decode = last ? chatDecode(last) : null;
                  return (
                    <tr key={`${eng.base_url}|${m?.id ?? ""}`}>
                      <td>
                        <div className="cell-flex">
                          <EngineIcon {...engineMeta(eng.kind)} name={ENGINE_NAMES[eng.kind]} size={22} />
                          <span className="cell-main">{ENGINE_NAMES[eng.kind]}</span>
                          {eng.version && <Chip>{eng.version}</Chip>}
                        </div>
                      </td>
                      <td className="truncate" style={{ maxWidth: 0, width: "28%" }} title={m ? m.id : undefined}>{m ? modelName(m.id) : <span className="subtle">no model loaded</span>}</td>
                      <td className="num fig">{m?.context_length ? tokensText(m.context_length) : m ? <Unknown why="The server does not report its context length" /> : null}</td>
                      <td className="num fig">{slots ?? (m ? <Unknown why="Started outside Anvil, so its parallel slots are not known" /> : null)}</td>
                      <td className={`num fig ${markClass(t)}`} title={markLabel(t)}>{decode != null ? tps(decode) : m ? <Unknown why="No benchmark of this model on this engine yet" /> : null}</td>
                      <td className="num fig"><ToBest t={t} /></td>
                      <td>
                        {m ? <Badge tone="ok">Model loaded</Badge> : <Badge tone="warn" title="The server answers but has no model in memory">Server on, no model</Badge>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        ) : (
          <EmptyState icon="engine" title="No engine is running" compact action={<Button size="sm" icon="play" onClick={() => onNavigate("engines")}>Open Engines</Button>}>
            Start LM Studio, llama.cpp, Ollama or Strata to chat and benchmark.
          </EmptyState>
        )}
      </Section>

      <Section
        title="Latest results"
        hint={
          anyMarked ? (
            <span className="row" style={{ gap: 12 }}>
              <span className="t-key t-best">Fastest like for like</span>
              <span className="t-key t-pb">Engine's best</span>
              <span className="t-key t-slow">Slower than its best</span>
            </span>
          ) : results && results.length > 0 ? `${results.length} saved` : undefined
        }
        actions={<Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => onNavigate("benchmarks")}>All results</Button>}
      >
        {results === null ? (
          <div className="stack" role="status" aria-label="Loading results">
            <Skeleton height={36} />
            <Skeleton height={36} />
          </div>
        ) : results.length === 0 ? (
          <EmptyState icon="benchmarks" title="No results yet" compact action={<Button size="sm" icon="benchmarks" onClick={() => onNavigate("benchmarks")}>Run a benchmark</Button>}>
            Each run is saved with its machine, thinking state, slots and a validity verdict.
          </EmptyState>
        ) : (
          <TableWrap>
            <table className="home-latest">
              <thead>
                <tr>
                  <th>Model and suite</th>
                  <th>Engine</th>
                  <th>Thinking</th>
                  <th className="num">Slots</th>
                  <th className="num">Chat decode <span className="th-unit">tok/s</span></th>
                  <th>Verdict</th>
                  <th className="num">Date</th>
                </tr>
              </thead>
              <tbody>
                {results.slice(0, LATEST).map((r) => {
                  const t = marks.get(r.id);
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
                      <td className="num fig">{slots ?? <Unknown why="Not recorded with this result" />}</td>
                      <td className={`num fig ${markClass(t)}`} title={markLabel(t)}>{decode != null ? tps(decode) : ""}</td>
                      <td><Badge tone={VERDICT_TONE[r.validity] ?? "neutral"} title={r.validity_notes.join("; ") || undefined}>{r.validity}</Badge></td>
                      <td className="num fig subtle">{r.created_at.slice(0, 10)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
    </div>
  );
}
