// What Chat shows instead of a dead end: start an engine from a saved profile when none is
// running, or load a model when the running engine has none loaded.
import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, type EngineModel, type EngineStatus, type Profile } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Icon, Notice } from "../ui";

function portOf(url: string): number | null {
  const m = url.match(/:(\d+)(?:\/|$)/);
  return m ? Number(m[1]) : null;
}

/** No engine answers: offer the saved profiles, each one click to start. */
export function StartEngine({ onStarted, onOpenEngines }: { onStarted: () => Promise<boolean>; onOpenEngines?: () => void }) {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.profilesList().then(setProfiles).catch(() => setProfiles([]));
  }, []);

  const start = async (p: Profile) => {
    setStarting(p.name);
    setError(null);
    try {
      await api.engineStart(p);
      // The engine takes a moment to answer; look for it for up to a minute.
      for (let i = 0; i < 40; i++) {
        if (await onStarted()) return;
        await new Promise((r) => setTimeout(r, 1500));
      }
      setError(`${p.name} started but is not answering yet. Its console is on the Engines page.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setStarting(null);
    }
  };

  return (
    <div className="chat-start" role="region" aria-label="Start an engine">
      <span className="empty-icon"><Icon name="engine" size={22} /></span>
      <p className="empty-title">No engine is running</p>
      <p className="muted">Start one of your profiles and Chat picks it up as soon as it answers.</p>
      {error && <Notice tone="error">{error}</Notice>}
      {profiles === null ? null : profiles.length > 0 ? (
        <ul className="start-list">
          {profiles.slice(0, 6).map((p) => (
            <li key={p.name}>
              <span className="start-name">
                <strong>{p.name}</strong>
                <span className="small muted truncate">{ENGINE_NAMES[p.engine]}{p.model ? ` · ${p.model.split(/[\\/]/).pop()}` : ""}</span>
              </span>
              <Button size="sm" variant="primary" icon="play" loading={starting === p.name} disabled={starting !== null && starting !== p.name} onClick={() => void start(p)}>Start</Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">You have no profiles yet.</p>
      )}
      {onOpenEngines && <Button icon="engine" onClick={onOpenEngines}>Open Engines</Button>}
    </div>
  );
}

/** The engine runs but has no chat model loaded: load one (LM Studio) or pick one that loads on demand. */
export function LoadModel({ engine, onLoaded, onPick, onOpenEngines }: { engine: EngineStatus; onLoaded: () => Promise<boolean>; onPick: (id: string) => void; onOpenEngines?: () => void }) {
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const available: EngineModel[] = engine.models.filter((m) => !m.embedding && !m.loaded);
  const canLoad = engine.kind === "lmstudio";
  const onDemand = engine.kind === "ollama" || engine.kind === "llamaswap";

  const load = async (m: EngineModel) => {
    setLoading(m.id);
    setError(null);
    try {
      await api.engineLaunch({ engine: "lmstudio", model: m.id, port: portOf(engine.base_url), context: null, parallel: null });
      for (let i = 0; i < 40; i++) {
        if (await onLoaded()) return;
        await new Promise((r) => setTimeout(r, 1500));
      }
      setError(`${m.id} is still loading. Try again in a moment.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="chat-start" role="region" aria-label="Load a model">
      <span className="empty-icon"><Icon name="models" size={22} /></span>
      <p className="empty-title">{ENGINE_NAMES[engine.kind]} has no model loaded</p>
      <p className="muted">{canLoad ? "Load one to start chatting. It uses an 8K context; set a longer one in a profile." : onDemand ? "Pick one: it loads with your first message." : "Load a model in the engine, or start a profile that serves one."}</p>
      {error && <Notice tone="error">{error}</Notice>}
      {available.length > 0 && (canLoad || onDemand) && (
        <ul className="start-list">
          {available.slice(0, 8).map((m) => (
            <li key={m.id}>
              <span className="start-name">
                <strong className="truncate">{m.id}</strong>
                <span className="small muted">{[m.quantization, m.context_length ? `up to ${Math.round(m.context_length / 1024)}K context` : null].filter(Boolean).join(" · ")}</span>
              </span>
              {canLoad ? (
                <Button size="sm" variant="primary" icon="play" loading={loading === m.id} disabled={loading !== null && loading !== m.id} onClick={() => void load(m)}>Load</Button>
              ) : (
                <Button size="sm" variant="primary" icon="check" onClick={() => onPick(m.id)}>Use</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {onOpenEngines && <Button icon="engine" onClick={onOpenEngines}>Open Engines</Button>}
    </div>
  );
}
