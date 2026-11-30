import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, type EngineRun, type RunState } from "../../lib/api";
import { errorText } from "../../lib/format";

const STATE_LABEL: Record<RunState, string> = {
  running: "running",
  starting: "starting",
  external: "external",
  stopped: "stopped",
  crashed: "crashed",
};

const STATE_PILL: Record<RunState, string> = {
  running: "pill ok",
  starting: "pill warn",
  external: "pill",
  stopped: "pill",
  crashed: "pill bad",
};

// Engine status: what Anvil started (running, starting, stopped, crashed with the last log
// lines) and servers started elsewhere (external). Refreshes every 5 seconds.
export default function EngineStatusPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const [runs, setRuns] = useState<EngineRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [fullLog, setFullLog] = useState<{ key: string; lines: string[] } | null>(null);

  async function load() {
    try {
      setRuns(await api.engineRuns());
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 5000);
    return () => clearInterval(id);
  }, [refreshKey]);

  async function act(key: string, what: "restart" | "stop") {
    setBusy(key);
    setError(null);
    try {
      if (what === "restart") await api.engineRestart(key);
      else await api.engineStop(key);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
      await load();
    }
  }

  async function showLog(key: string) {
    if (fullLog?.key === key) {
      setFullLog(null);
      return;
    }
    try {
      setFullLog({ key, lines: await api.engineLogs(key) });
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <section className="engine-status">
      <h2>Engine status</h2>
      <div className="toolbar">
        <button onClick={() => void load()}>Check status</button>
      </div>
      {error && <div className="notice error">{error}</div>}
      {runs === null ? (
        <p className="muted">Checking engines...</p>
      ) : runs.length === 0 ? (
        <p className="muted">No engine is running, and Anvil has not started one in this session.</p>
      ) : (
        <div className="cards">
          {runs.map((r) => {
            const managed = r.state !== "external";
            const live = r.state === "running" || r.state === "starting";
            return (
              <div key={r.key} className="card" role="group" aria-label={r.key}>
                <h3>
                  {ENGINE_NAMES[r.engine]} <span className={STATE_PILL[r.state]}>{STATE_LABEL[r.state]}</span>
                </h3>
                <p className="muted mono">
                  {managed ? r.key : "started outside Anvil"} · {r.base_url}
                  {r.version ? ` · ${r.version}` : ""}
                  {r.pid != null && live ? ` · pid ${r.pid}` : ""}
                  {r.exit_code != null && !live ? ` · exit code ${r.exit_code}` : ""}
                </p>
                {r.loaded_models.length > 0 && <p className="mono">Loaded: {r.loaded_models.join(", ")}</p>}
                {r.note && <p className={r.state === "crashed" ? "notice error" : "muted"}>{r.note}</p>}
                {r.last_lines.length > 0 && (
                  <pre className="log" aria-label={`last log lines of ${r.key}`}>
                    {r.last_lines.join("\n")}
                  </pre>
                )}
                {managed && (
                  <div className="toolbar">
                    {r.can_restart && (
                      <button onClick={() => void act(r.key, "restart")} disabled={busy !== null}>
                        {busy === r.key ? "Working..." : r.state === "crashed" || r.state === "stopped" ? `Run ${r.key} again` : `Restart ${r.key}`}
                      </button>
                    )}
                    {live && r.pid != null && (
                      <button className="danger" onClick={() => void act(r.key, "stop")} disabled={busy !== null}>
                        Stop {r.key}
                      </button>
                    )}
                    <button onClick={() => void showLog(r.key)}>{fullLog?.key === r.key ? "Hide log" : "Full log"}</button>
                  </div>
                )}
                {fullLog?.key === r.key && (
                  <pre className="log" aria-label={`log of ${r.key}`}>
                    {fullLog.lines.length ? fullLog.lines.join("\n") : "No output yet."}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
