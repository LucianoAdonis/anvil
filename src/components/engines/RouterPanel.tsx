import { useEffect, useState } from "react";
import { api, chatApi, type RouterModelState, type RouterModelView, type RouterStatus } from "../../lib/api";
import { errorText } from "../../lib/format";
import { refreshEngines } from "../../lib/engineStatus";
import { Badge, Button, Notice, Section, TableWrap, type Tone } from "../ui";

// The llama.cpp router (0.6): one llama-server that serves every llama.cpp profile by name, so
// every tool uses one URL and models load and unload on demand. Rust: router_run.rs.

const STATE: Record<RouterModelState, { label: string; tone: Tone }> = {
  loaded: { label: "loaded", tone: "ok" },
  sleeping: { label: "sleeping", tone: "ok" },
  loading: { label: "loading", tone: "warn" },
  downloading: { label: "downloading", tone: "warn" },
  unloaded: { label: "not loaded", tone: "neutral" },
  incomplete: { label: "download incomplete", tone: "warn" },
  failed: { label: "failed", tone: "bad" },
  unknown: { label: "unknown", tone: "neutral" },
};

const BUSY: RouterModelState[] = ["loading", "downloading"];

export default function RouterPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const [status, setStatus] = useState<RouterStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function load() {
    try {
      setStatus(await api.routerStatus());
    } catch (e) {
      setError(errorText(e));
    }
  }

  useEffect(() => {
    void load();
  }, [refreshKey]);

  // While a model loads, look again every two seconds.
  const loading = status?.models.some((m) => BUSY.includes(m.state)) ?? false;
  useEffect(() => {
    if (!loading) return;
    const t = window.setInterval(() => void load(), 2000);
    return () => window.clearInterval(t);
  }, [loading]);

  async function act(what: string, run: () => Promise<string>) {
    setBusy(what);
    setError(null);
    setMessage(null);
    try {
      setMessage(await run());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
      // Running now and the status bar read the same change at once, not on the next poll.
      await Promise.all([load(), refreshEngines({ force: true }).catch(() => undefined)]);
    }
  }

  if (!status || !status.installed) return null;

  const url = status.base_url ? `${status.base_url}/v1` : null;

  async function copyUrl() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  const hint = "One llama-server that serves every llama.cpp profile by name: tools use one URL and pick a profile as the model. Models load when a request names them, and idle ones unload to make room.";

  if (!status.supported) {
    return (
      <Section title="llama.cpp router" hint={hint}>
        <Notice tone="info">This llama.cpp build has no router mode, so each profile starts on a server of its own. Update llama.cpp above to use one URL for every profile.</Notice>
      </Section>
    );
  }

  return (
    <Section title="llama.cpp router" hint={hint}>
      <div className="llamacpp-router">
        {error && <Notice tone="error">{error}</Notice>}
        {message && <Notice tone="success">{message}</Notice>}
        {!status.enabled && <Notice tone="info">The router is off in Settings, so llama.cpp profiles start on servers of their own. You can still run it here.</Notice>}
        <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {status.running ? <Badge tone="ok" dot>running</Badge> : <Badge>stopped</Badge>}
          {url ? (
            <>
              <code className="mono">{url}</code>
              <Button size="sm" variant="ghost" icon="copy" onClick={() => void copyUrl()}>{copied ? "Copied" : "Copy URL"}</Button>
              <Button size="sm" icon="stop" loading={busy === "stop"} disabled={busy !== null} onClick={() => void act("stop", async () => (await api.routerStop()).message)}>Stop router</Button>
            </>
          ) : (
            <Button size="sm" icon="play" loading={busy === "start"} disabled={busy !== null} onClick={() => void act("start", async () => `The llama.cpp router answers on ${await api.routerStart()}/v1`)}>Start router</Button>
          )}
        </div>
        {status.preset_path && (
          <p className="small subtle row" style={{ gap: 6, alignItems: "center" }}>
            <span>Preset file (Anvil rewrites it on every load):</span>
            <code className="mono truncate" title={status.preset_path}>{status.preset_path}</code>
            <Button size="sm" variant="ghost" icon="folder" onClick={() => void chatApi.revealFile(status.preset_path).catch((e) => setError(errorText(e)))}>Show preset file</Button>
          </p>
        )}
        {status.models.length === 0 ? (
          <p className="muted small">No llama.cpp profiles yet. Save one on the Profiles page, or quick launch a model file, and it shows up here by name.</p>
        ) : (
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Model name</th>
                  <th>From</th>
                  <th>Status</th>
                  <th><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {status.models.map((m) => (
                  <RouterRow key={m.id} m={m} running={status.running} busy={busy} onLoad={() => void act(`load:${m.id}`, () => api.routerLoad(m.id))} onUnload={() => void act(`unload:${m.id}`, () => api.routerUnload(m.id))} />
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {status.skipped.length > 0 && (
          <div className="small muted">
            <p>These profiles start on a server of their own:</p>
            <ul>
              {status.skipped.map((s) => (
                <li key={s.name}>
                  <span className="mono">{s.name}</span>: {s.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
}

function RouterRow({ m, running, busy, onLoad, onUnload }: { m: RouterModelView; running: boolean; busy: string | null; onLoad: () => void; onUnload: () => void }) {
  const s = STATE[m.state] ?? STATE.unknown;
  const inMemory = m.state === "loaded" || m.state === "sleeping";
  const title = m.state === "failed" && m.exit_code != null ? `It exited with code ${m.exit_code}; the router's console has the details` : undefined;
  return (
    <tr>
      <td className="mono cell-main">{m.id}</td>
      <td className="small muted">{m.profile == null ? "llama.cpp cache" : m.profile.startsWith("llamacpp-quick-") ? "quick launch" : m.profile}</td>
      <td>
        <Badge tone={s.tone} dot title={title}>{s.label}</Badge>
      </td>
      <td className="actions">
        <div className="row">
          {inMemory ? (
            <Button size="sm" icon="stop" loading={busy === `unload:${m.id}`} disabled={busy !== null} onClick={onUnload}>Unload</Button>
          ) : (
            <Button size="sm" icon="play" loading={busy === `load:${m.id}`} disabled={busy !== null || BUSY.includes(m.state)} onClick={onLoad}>{running ? "Load" : "Start and load"}</Button>
          )}
        </div>
      </td>
    </tr>
  );
}
