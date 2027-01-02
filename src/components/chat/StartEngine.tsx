// What Chat shows instead of a dead end: start an engine from a saved profile when none is
// running, or load a model when the running engine has none loaded. Both go through the start
// guard like every other start: a server that already serves it is used (and said so), a refusal
// offers "Use port N" and "Replace", and a start is ready only when Anvil's own run is.
import ModelIcon from "../ModelIcon";
import { t } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, type EngineModel, type EngineStatus, type LibraryFile, type Profile, type StartedEngine } from "../../lib/api";
import RunModelButton from "../engines/RunModelButton";
import { useGoTo } from "../../lib/nav";
import { errorText, isQuickLaunch } from "../../lib/format";
import { trackStartedDetailed } from "../../lib/engineStatus";
import { readyModel, refusalAfter, withConsoleHint, type Refusal } from "../../lib/startOutcome";
import { RefusalNote, StartedNote } from "../engines/StartDecisionNote";
import { Button, Icon, Notice } from "../ui";

/** How long Chat waits for a started engine before saying it is not answering yet. */
const CHAT_START_TIMEOUT_MS = 60_000;

/** Wait for a start to be ready by Anvil's run (or, without one, the server and its model), then
 *  for Chat to see it. The error to show, or null when it is up. */
export async function waitForStart(s: StartedEngine, model: string | null, name: string, seen: () => Promise<boolean>): Promise<string | null> {
  // This start's own outcome and message (two loads into one router settle apart).
  const settled = await trackStartedDetailed(s, { wantModel: s.engine !== "ollama" && s.engine !== "llamaswap", model: readyModel(s.engine, model, isQuickLaunch(s.profile)), timeoutMs: CHAT_START_TIMEOUT_MS }).done;
  const r = settled.result;
  if (r === "crashed") {
    return withConsoleHint(settled.message ?? t("{name} stopped before it was ready.", { name }));
  }
  if (r === "stopped") return t("{name} was stopped before it was ready.", { name });
  // Ready (or reused): Chat looks for it, a few times while the list catches up.
  for (let i = 0; i < 5; i++) {
    if (await seen()) return null;
    await new Promise((res) => setTimeout(res, 1000));
  }
  return r === "timeout" ? t("{name} started but is not answering yet. Its console is on the Engines page.", { name }) : t("{name} is up, but Chat does not see it yet. Try again in a moment.", { name });
}

function portOf(url: string): number | null {
  const m = url.match(/:(\d+)(?:\/|$)/);
  return m ? Number(m[1]) : null;
}

/** No engine answers: offer the saved profiles, each one click to start. */
export function StartEngine({ onStarted, onOpenEngines }: { onStarted: () => Promise<boolean>; onOpenEngines?: () => void }) {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ profile: Profile; refusal: Refusal } | null>(null);
  const [started, setStarted] = useState<StartedEngine | null>(null);
  // Without profiles (a newcomer has none), the library's files: Run loads one in an installed engine.
  const [files, setFiles] = useState<LibraryFile[] | null>(null);
  const goTo = useGoTo();

  useEffect(() => {
    api.profilesList().then(setProfiles).catch(() => setProfiles([]));
    api.libraryScan().then((l) => setFiles((l ?? []).filter((f) => !f.mmproj && !f.extra_shard))).catch(() => setFiles([]));
  }, []);

  const start = async (p: Profile, opts: { port?: number; replace?: boolean } = {}) => {
    const profile = opts.port ? { ...p, port: opts.port } : p;
    setStarting(p.name);
    setError(null);
    setRefused(null);
    setStarted(null);
    try {
      const s = opts.replace ? await api.engineStart(profile, { replace: true }) : await api.engineStart(profile);
      setStarted(s ?? null);
      const failed = s ? await waitForStart(s, p.model, p.name, onStarted) : (await onStarted()) ? null : t("{name} is not answering yet.", { name: p.name });
      if (failed) setError(failed);
    } catch (e) {
      const reason = errorText(e);
      const refusal = await refusalAfter({ engine: p.engine, profile }, reason);
      if (refusal) setRefused({ profile: p, refusal });
      else setError(reason);
    } finally {
      setStarting(null);
    }
  };

  return (
    <div className="chat-start" role="region" aria-label={t("Start an engine")}>
      <span className="empty-icon"><Icon name="engine" size={22} /></span>
      <p className="empty-title">{t("No engine is running")}</p>
      <p className="muted">
        {profiles && profiles.length > 0
          ? t("Start one of your profiles and Chat picks it up as soon as it answers.")
          : files && files.length > 0
            ? t("Run a model from your library and Chat picks it up as soon as it answers.")
            : t("Download a model, then Run loads it here.")}
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      <StartedNote started={started} />
      {refused && (
        <RefusalNote
          refusal={refused.refusal}
          busy={starting !== null}
          onUsePort={(port) => void start(refused.profile, { port })}
          onReplace={() => void start(refused.profile, { replace: true })}
        />
      )}
      {profiles === null ? null : profiles.length > 0 ? (
        <ul className="start-list">
          {profiles.slice(0, 6).map((p) => (
            <li key={p.name}>
              <span className="start-name">
                <strong>{p.name}</strong>
                <span className="small muted truncate">{ENGINE_NAMES[p.engine]}{p.model ? ` · ${p.model.split(/[\\/]/).pop()}` : ""}</span>
              </span>
              <Button size="sm" variant="primary" icon="play" loading={starting === p.name} disabled={starting !== null && starting !== p.name} onClick={() => void start(p)}>{t("Start")}</Button>
            </li>
          ))}
        </ul>
      ) : null}
      {profiles !== null && files !== null && files.length > 0 && (
        <>
          {profiles.length > 0 && <p className="small muted">{t("Or run a file from your library:")}</p>}
          <ul className="start-list" aria-label={t("Models in your library")}>
            {files.slice(0, 6).map((f) => (
              <li key={f.path}>
                <ModelIcon name={f.file_name} repo={f.repo} size={28} />
                <span className="start-name">
                  <strong className="truncate">{f.file_name}</strong>
                  {f.repo && <span className="small muted truncate">{f.repo}</span>}
                </span>
                <RunModelButton variant={profiles.length === 0 ? "primary" : "secondary"} target={{ path: f.path, file_name: f.file_name, name: null }} label={f.file_name} />
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="row">
        {profiles !== null && files !== null && profiles.length === 0 && files.length === 0 && (
          <Button variant="primary" icon="sparkles" onClick={() => goTo("discover")}>{t("Find a model")}</Button>
        )}
        {onOpenEngines && <Button icon="engine" onClick={onOpenEngines}>{t("Open Engines")}</Button>}
      </div>
    </div>
  );
}

/** The note Rust puts on a llama-server in router mode (anvil-core engines::identify ROUTER_NOTE). */
const ROUTER_NOTE = "llama.cpp router";

/** Engines that load a model on its first request: Ollama, llama-swap, Magnitude and the llama.cpp router. */
export function loadsOnDemand(engine: Pick<EngineStatus, "kind" | "note">): boolean {
  return engine.kind === "ollama" || engine.kind === "llamaswap" || engine.kind === "magnitude" || (engine.kind === "llamacpp" && (engine.note ?? "").startsWith(ROUTER_NOTE));
}

/** The engine runs but has no chat model loaded: load one (LM Studio) or pick one that loads on demand. */
export function LoadModel({ engine, onLoaded, onPick, onOpenEngines }: { engine: EngineStatus; onLoaded: () => Promise<boolean>; onPick: (id: string) => void; onOpenEngines?: () => void }) {
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ model: EngineModel; refusal: Refusal } | null>(null);
  const [started, setStarted] = useState<StartedEngine | null>(null);
  const available: EngineModel[] = engine.models.filter((m) => !m.embedding && !m.loaded);
  const canLoad = engine.kind === "lmstudio";
  const onDemand = loadsOnDemand(engine);

  const load = async (m: EngineModel, opts: { port?: number; replace?: boolean } = {}) => {
    const port = opts.port ?? portOf(engine.base_url);
    setLoading(m.id);
    setError(null);
    setRefused(null);
    setStarted(null);
    try {
      const s = await api.engineLaunch({ engine: "lmstudio", model: m.id, port, context: null, parallel: null, ...(opts.replace ? { replace: true } : {}) });
      setStarted(s ?? null);
      const failed = s ? await waitForStart(s, m.id, m.id, onLoaded) : (await onLoaded()) ? null : t("{id} is still loading. Try again in a moment.", { id: m.id });
      if (failed) setError(failed);
    } catch (e) {
      const reason = errorText(e);
      const refusal = await refusalAfter({ engine: "lmstudio", model: m.id, port }, reason);
      if (refusal) setRefused({ model: m, refusal });
      else setError(reason);
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="chat-start" role="region" aria-label={t("Load a model")}>
      <span className="empty-icon"><Icon name="models" size={22} /></span>
      <p className="empty-title">{t("{kind} has no model loaded", { kind: ENGINE_NAMES[engine.kind] })}</p>
      <p className="muted">{canLoad ? t("Load one to start chatting. It uses an 8K context; set a longer one in a profile.") : onDemand ? t("Pick one: it loads with your first message.") : t("Load a model in the engine, or start a profile that serves one.")}</p>
      {error && <Notice tone="error">{error}</Notice>}
      <StartedNote started={started} />
      {refused && (
        <RefusalNote
          refusal={refused.refusal}
          busy={loading !== null}
          onUsePort={(port) => void load(refused.model, { port })}
          onReplace={() => void load(refused.model, { replace: true })}
        />
      )}
      {available.length > 0 && (canLoad || onDemand) && (
        <ul className="start-list">
          {available.slice(0, 8).map((m) => (
            <li key={m.id}>
              <ModelIcon name={m.id} size={28} />
              <span className="start-name">
                <strong className="truncate">{m.id}</strong>
                <span className="small muted">{[m.quantization, m.context_length ? t("up to {context_length}K context", { context_length: Math.round(m.context_length / 1024) }) : null].filter(Boolean).join(" · ")}</span>
              </span>
              {canLoad ? (
                <Button size="sm" variant="primary" icon="play" loading={loading === m.id} disabled={loading !== null && loading !== m.id} onClick={() => void load(m)}>{t("Load")}</Button>
              ) : (
                <Button size="sm" variant="primary" icon="check" onClick={() => onPick(m.id)}>{t("Use")}</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {onOpenEngines && <Button icon="engine" onClick={onOpenEngines}>{t("Open Engines")}</Button>}
    </div>
  );
}
