import { useEffect, useState } from "react";
import type { PageId } from "../App";
import { api, type EngineStatus, type HardwareInfo, type BenchResult, ENGINE_NAMES } from "../lib/api";
import { bytes, errorText, tps } from "../lib/format";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { Badge, Button, Card, CardHeader, Chip, EmptyState, Notice, ProgressBar, Skeleton, Stat } from "../components/ui";

export default function Home({ onNavigate }: { onNavigate: (p: PageId) => void }) {
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [enginesLoaded, setEnginesLoaded] = useState(false);
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [results, setResults] = useState<BenchResult[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        await Promise.allSettled([
          api.enginesDetect().then((data) => {
            if (!cancelled) setEngines(data);
          }).finally(() => {
            if (!cancelled) setEnginesLoaded(true);
          }),
          api.hardware().then((data) => {
            if (!cancelled) setHardware(data);
          }),
          api.resultsList().then((data) => {
            if (!cancelled) setResults(data);
          }),
        ]);
      } catch (e) {
        if (!cancelled) setError(errorText(e));
      }
    }

    load();

    return () => {
      cancelled = true;
    };
  }, []);

  const runningEngines = engines.filter((e) => e.running);
  const lastResult = results[0] ?? null;
  const lastChat = lastResult?.scenarios.find((s) => s.id === "chat") ?? null;
  const gpu = hardware?.gpus[0] ?? null;
  const vramFreeMb = gpu ? gpu.vram_total_mb - (gpu.vram_used_mb ?? 0) : null;
  const loadedModels = runningEngines.reduce((n, e) => n + e.models.filter((m) => m.loaded && !m.embedding).length, 0);

  return (
    <div className="page">
      <div className="hero" style={{ margin: "24px 0 20px" }}>
        <div style={{ position: "relative", zIndex: 1 }}>
          <div className="eyebrow">Home</div>
          <h1>Anvil</h1>
          <p className="lead">Your local LLM workbench. Run engines, keep one model library, and measure speed with repeatable tests.</p>
        </div>
        <div className="actions">
          <Button icon="engine" onClick={() => onNavigate("engines")}>Manage engines</Button>
          <Button variant="primary" icon="benchmarks" onClick={() => onNavigate("benchmarks")}>Run a benchmark</Button>
        </div>
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      <div className="grid-tiles">
        <Stat
          label="Engines"
          icon="engine"
          tone={runningEngines.length ? "ok" : undefined}
          value={enginesLoaded ? runningEngines.length : <Skeleton width={28} height={24} />}
          unit="running"
          hint={`${loadedModels} ${loadedModels === 1 ? "model" : "models"} loaded`}
        />
        <Stat
          label="Free VRAM"
          icon="hardware"
          value={vramFreeMb != null ? (vramFreeMb / 1024).toFixed(1) : <Skeleton width={60} height={24} />}
          unit="GB"
          hint={gpu ? `of ${(gpu.vram_total_mb / 1024).toFixed(1)} GB` : "Reading GPU"}
        >
          {gpu && gpu.vram_used_mb != null && <ProgressBar label="GPU memory in use" value={gpu.vram_used_mb} max={gpu.vram_total_mb} />}
        </Stat>
        <Stat
          label="Free memory"
          icon="memory"
          value={hardware ? (hardware.ram_available_bytes / 1e9).toFixed(0) : <Skeleton width={60} height={24} />}
          unit="GB"
          hint={hardware ? `of ${bytes(hardware.ram_total_bytes)}` : "Reading memory"}
        >
          {hardware && <ProgressBar label="Memory in use" value={hardware.ram_total_bytes - hardware.ram_available_bytes} max={hardware.ram_total_bytes} />}
        </Stat>
        <Stat label="Saved results" icon="benchmarks" value={results.length} hint={lastResult ? `Latest ${lastResult.created_at.slice(0, 10)}` : "None yet"} />
      </div>

      <div className="split" style={{ marginTop: 20 }}>
        <Card>
          <CardHeader title="Running engines" actions={<Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => onNavigate("dashboard")}>Dashboard</Button>} />
          {!enginesLoaded ? (
            <div className="stack">
              <Skeleton height={40} />
              <Skeleton height={40} />
            </div>
          ) : runningEngines.length > 0 ? (
            <>
              <p className="muted small" style={{ marginBottom: 12 }}>{`${runningEngines.length} ${runningEngines.length === 1 ? "engine" : "engines"} running`}</p>
              <div className="stack">
                {runningEngines.map((eng) => {
                  const meta = engineMeta(eng.kind);
                  const loaded = eng.models.filter((m) => m.loaded && !m.embedding);
                  return (
                    <div key={eng.base_url} className="cell-flex" style={{ padding: "10px 12px", border: "1px solid var(--line)", borderRadius: 10, background: "var(--surface-2)" }}>
                      <EngineIcon {...meta} size={36} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="row" style={{ gap: 8 }}>
                          <strong>{ENGINE_NAMES[eng.kind]}</strong>
                          {eng.version && <Chip>{eng.version}</Chip>}
                        </div>
                        <div className="small muted truncate">
                          {loaded.length > 0 ? loaded.map((m) => m.id).join(", ") : "no model loaded"}
                        </div>
                      </div>
                      {loaded.length > 0 ? <Badge tone="ok" dot>Model loaded</Badge> : <Badge tone="warn" dot title="The server answers but has no model in memory">Server on, no model</Badge>}
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <EmptyState icon="engine" title="No engine is running" compact action={<Button size="sm" icon="play" onClick={() => onNavigate("engines")}>Open Engines</Button>}>
              Start LM Studio, llama.cpp, Ollama or Strata to chat and benchmark.
            </EmptyState>
          )}
        </Card>

        <div className="stack">
          <Card>
            <CardHeader title="This machine" actions={<Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => onNavigate("hardware")}>Details</Button>} />
            {hardware ? (
              <dl className="dl">
                <dt>CPU</dt>
                <dd>{hardware.cpu_brand}</dd>
                {hardware.gpus.map((g, i) => (
                  <div key={i} style={{ display: "contents" }}>
                    <dt>GPU</dt>
                    <dd>{g.name} <span className="muted">({(g.vram_total_mb / 1024).toFixed(0)} GB VRAM)</span></dd>
                  </div>
                ))}
                <dt>RAM</dt>
                <dd className="num">{bytes(hardware.ram_total_bytes)}</dd>
                <dt>OS</dt>
                <dd>{hardware.os}{hardware.os_version ? ` ${hardware.os_version}` : ""}</dd>
              </dl>
            ) : (
              <div className="stack" role="status" aria-label="Loading hardware info">
                <Skeleton width="80%" />
                <Skeleton width="60%" />
                <Skeleton width="40%" />
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Last benchmark" actions={<Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => onNavigate("community")}>Community</Button>} />
            {lastResult ? (
              <>
                <div className="row" style={{ justifyContent: "space-between", flexWrap: "nowrap" }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="cell-main truncate">{lastResult.model}</div>
                    <div className="small muted">
                      {ENGINE_NAMES[lastResult.engine] ?? lastResult.engine} · {lastResult.suite} suite · thinking {lastResult.thinking || "default"}
                    </div>
                  </div>
                  <Badge tone={lastResult.validity === "valid" ? "ok" : lastResult.validity === "noisy" ? "warn" : "bad"}>{lastResult.validity}</Badge>
                </div>
                {lastChat && lastChat.decode_tps.median != null && (
                  <div style={{ marginTop: 12 }}>
                    <span className="big-num">{tps(lastChat.decode_tps.median)}</span>
                    <span className="muted"> tok/s chat decode</span>
                  </div>
                )}
              </>
            ) : (
              <p className="muted">No benchmarks yet</p>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
