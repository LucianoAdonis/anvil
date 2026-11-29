import { useEffect, useState } from "react";
import type { PageId } from "../App";
import { api, type EngineStatus, type HardwareInfo, type BenchResult, ENGINE_NAMES } from "../lib/api";
import { bytes, errorText, tps } from "../lib/format";

export default function Home({ onNavigate }: { onNavigate: (p: PageId) => void }) {
  const [engines, setEngines] = useState<EngineStatus[]>([]);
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
          }),
          api.hardware().then((data) => {
            if (!cancelled) setHardware(data);
          }),
          api.resultsList().then((data) => {
            if (!cancelled) setResults(data);
          }),
        ]);
      } catch (e) {
        // Handle any unexpected top-level error, though individual failures are caught above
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

  return (
    <div>
      <h1>Anvil</h1>
      {error && <div className="notice error">{error}</div>}
      <p className="lead">Overview of your local LLM setup.</p>

      <div className="cards">
        {/* Engines Card */}
        <div className="card stat-card" style={{ "--bar": "var(--accent)" } as React.CSSProperties}>
          <h3>Engines</h3>
          {runningEngines.length > 0 ? (
            <>
              <div className="big num">{runningEngines.length}</div>
              <p className="muted mono">{`${runningEngines.length} ${runningEngines.length === 1 ? "engine" : "engines"} running`}</p>
              <ul style={{ margin: "8px 0", paddingLeft: "20px" }}>
                {runningEngines.map((eng) => (
                  <li key={eng.kind} className="muted mono" style={{ marginBottom: "4px" }}>
                    <strong>{ENGINE_NAMES[eng.kind]}</strong>:{" "}
                    {eng.models.some((m) => m.loaded && !m.embedding) ? eng.models.filter((m) => m.loaded && !m.embedding).map((m) => m.id).join(", ") : "no model loaded"}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <div className="big num">0</div>
              <p className="muted mono">No engine is running</p>
            </>
          )}
          <button onClick={() => onNavigate("engines")}>Manage engines</button>
        </div>

        {/* This Machine Card */}
        <div className="card stat-card" style={{ "--bar": "#2f7d5b" } as React.CSSProperties}>
          <h3>This machine</h3>
          {hardware ? (
            <>
              <p><strong>CPU:</strong> {hardware.cpu_brand}</p>
              <ul style={{ margin: "4px 0", paddingLeft: "20px" }}>
                {hardware.gpus.map((gpu, i) => (
                  <li key={i} className="muted mono">
                    {gpu.name} ({(gpu.vram_total_mb / 1024).toFixed(0)} GB VRAM)
                  </li>
                ))}
              </ul>
              <p><strong>RAM:</strong> {bytes(hardware.ram_total_bytes)}</p>
            </>
          ) : (
            <p className="muted mono">Loading hardware info...</p>
          )}
        </div>

        {/* Last Benchmark Card */}
        <div className="card stat-card" style={{ "--bar": "#b7791f" } as React.CSSProperties}>
          <h3>Last benchmark</h3>
          {lastResult ? (
            <>
              <p><strong>Model:</strong> {lastResult.model}</p>
              <p><strong>Engine:</strong> {ENGINE_NAMES[lastResult.engine] ?? lastResult.engine}</p>
              <p><strong>Suite:</strong> {lastResult.suite}</p>
              {(() => {
                const chatScenario = lastResult.scenarios.find((s) => s.id === "chat");
                if (chatScenario && chatScenario.decode_tps.median != null) {
                  return (
                    <p className="num">
                      Chat decode: {tps(chatScenario.decode_tps.median)} tok/s
                    </p>
                  );
                }
                return null;
              })()}
            </>
          ) : (
            <>
              <p className="muted mono">No benchmarks yet</p>
            </>
          )}
          <button onClick={() => onNavigate("benchmarks")}>Run a benchmark</button>
        </div>
      </div>
    </div>
  );
}
