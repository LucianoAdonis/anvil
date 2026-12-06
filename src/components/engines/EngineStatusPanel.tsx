import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, type RunState } from "../../lib/api";
import { errorText, modelName, runName } from "../../lib/format";
import { checkedAgo, refreshEngines, useClock, useEngineStatus } from "../../lib/engineStatus";
import EngineIcon from "../EngineIcon";
import { engineMeta } from "../engineMeta";
import { Badge, Button, Card, EmptyState, Notice, Section, SkeletonCards, type Tone } from "../ui";
import AppliedSettings from "./AppliedSettings";

const STATE_LABEL: Record<RunState, string> = {
  running: "running",
  starting: "starting",
  external: "external",
  stopped: "stopped",
  crashed: "crashed",
};

const STATE_TONE: Record<RunState, Tone> = {
  running: "ok",
  starting: "warn",
  external: "neutral",
  stopped: "neutral",
  crashed: "bad",
};

// Engine status: what Anvil started (running, starting, stopped, crashed with the last log
// lines) and servers started elsewhere (external). Reads the shared engine state (one poll for
// every view, src/lib/engineStatus.ts); no timer of its own.
export default function EngineStatusPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const shared = useEngineStatus();
  const runs = shared.runs;
  const now = useClock();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [fullLog, setFullLog] = useState<{ key: string; lines: string[] } | null>(null);

  async function load() {
    await refreshEngines({ force: true });
  }

  useEffect(() => {
    if (refreshKey) void load();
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
    <Section
      title="Engine status"
      hint={checkedAgo(shared.updatedAt, now)}
      actions={<Button size="sm" icon="refresh" onClick={() => void load()}>Check status</Button>}
    >
      <div className="engine-status">
        {error && <Notice tone="error">{error}</Notice>}
        {runs === null ? (
          <SkeletonCards count={2} lines={2} label="Checking engines..." />
        ) : runs.length === 0 ? (
          <EmptyState icon="activity" title="Nothing to watch yet" compact>
            No engine is running, and Anvil has not started one in this session.
          </EmptyState>
        ) : (
          <div className="grid-cards">
            {runs.map((r) => {
              const managed = r.state !== "external";
              const live = r.state === "running" || r.state === "starting";
              const meta = engineMeta(r.engine);
              return (
                <Card key={r.key} role="group" aria-label={r.key} className="stack" style={{ gap: 10 }}>
                  <div className="cell-flex">
                    <EngineIcon {...meta} size={34} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <h3>{ENGINE_NAMES[r.engine]}</h3>
                      <p className="small subtle mono truncate">
                        {managed ? runName(r.key) : "started outside Anvil"} · {r.base_url}
                        {r.version ? ` · ${r.version}` : ""}
                        {r.pid != null && live ? ` · pid ${r.pid}` : ""}
                        {r.exit_code != null && !live ? ` · exit code ${r.exit_code}` : ""}
                      </p>
                    </div>
                    <Badge tone={STATE_TONE[r.state]} dot>{STATE_LABEL[r.state]}</Badge>
                  </div>
                  {r.loaded_models.length > 0 && (
<p className="small mono">Loaded: {r.loaded_models.map(modelName).join(", ")}</p>
                  )}
                  {r.note && (r.state === "crashed" ? <Notice tone="error">{r.note}</Notice> : <p className="small muted">{r.note}</p>)}
                  {(r.state === "running" || r.state === "external") && <AppliedSettings run={r} />}
                  {r.last_lines.length > 0 && (
                    <pre className="console" style={{ maxHeight: 140 }} aria-label={`last log lines of ${r.key}`}>
                      {r.last_lines.join("\n")}
                    </pre>
                  )}
                  {managed && (
                    <div className="card-foot" style={{ marginTop: 2 }}>
                      {r.can_restart && (
                        <Button size="sm" icon={r.state === "crashed" || r.state === "stopped" ? "play" : "refresh"} onClick={() => void act(r.key, "restart")} disabled={busy !== null} loading={busy === r.key}>
                          {busy === r.key ? "Working..." : r.state === "crashed" || r.state === "stopped" ? `Run ${runName(r.key)} again` : `Restart ${runName(r.key)}`}
                        </Button>
                      )}
                      {live && r.pid != null && (
                        <Button size="sm" variant="danger" icon="stop" onClick={() => void act(r.key, "stop")} disabled={busy !== null}>
                          Stop {runName(r.key)}
                        </Button>
                      )}
                      <span className="spacer" />
                      <Button size="sm" variant="ghost" icon="terminal" onClick={() => void showLog(r.key)}>{fullLog?.key === r.key ? "Hide log" : "Full log"}</Button>
                    </div>
                  )}
                  {fullLog?.key === r.key && (
                    <pre className="console" aria-label={`log of ${r.key}`}>
                      {fullLog.lines.length ? fullLog.lines.join("\n") : "No output yet."}
                    </pre>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </Section>
  );
}
