import { msg, t } from "../../lib/i18n";
import { useState } from "react";
import { ENGINE_NAMES, type EngineKind, type EngineModel } from "../../lib/api";
import type { EngineSnapshot } from "../../lib/engineStatus";
import { modelLabel } from "../../lib/chatView";
import { benchable } from "../bench/startLogic";
import { Badge, Button, Modal, Notice, Select, TableWrap, TextInput } from "../ui";
import { CopyReviewed } from "./EngineChooser";

type State = "Loaded" | "Available" | "Embedding" | "Remote model" | "Loading" | "Failed";

interface Model {
  id: string;
  state: State;
  context: number | null;
  quant: string | null;
  exit?: number;
}

interface Server {
  key: string;
  label: string;
  kind: EngineKind;
  endpoint: string | null;
  local: boolean;
  locked: boolean;
  running: boolean;
  version: string | null;
  models: Model[];
}

export interface Capture {
  at: number;
  servers: Server[];
}

function locationOf(base: string) {
  try {
    const u = new URL(base);
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || u.search || u.hash) throw new Error();
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
    if (u.hostname === "localhost") u.hostname = "127.0.0.1";
    const path = u.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
    return { id: u.origin + path, endpoint: base, local, label: local ? `:${u.port || (u.protocol === "https:" ? 443 : 80)}` : u.host };
  } catch {
    return { id: base, endpoint: null, local: false, label: t("unverified address") };
  }
}

function modelState(m: EngineModel): State {
  if (m.embedding) return msg("Embedding");
  if (!benchable(m)) return msg("Remote model");
  if (m.status === "failed" || (m.exit_code != null && m.exit_code !== 0)) return msg("Failed");
  if (m.status === "loading") return msg("Loading");
  return m.loaded ? msg("Loaded") : msg("Available");
}

/** Retain only the fields used for local comparison, never commands, logs or process data. */
function observe(snapshot: EngineSnapshot): Server[] {
  const servers = new Map<string, Server>();
  for (const d of snapshot.detected ?? []) {
    const loc = locationOf(d.base_url);
    const key = d.kind + "/" + loc.id;
    servers.set(key, {
      key, kind: d.kind, label: t("{name} on {address}", { name: ENGINE_NAMES[d.kind], address: loc.label }), endpoint: loc.endpoint, local: loc.local,
      locked: false, running: d.running, version: d.version,
      models: d.models.map(m => ({ id: m.id, state: modelState(m), context: m.context_length || null, quant: m.quantization, exit: m.exit_code })),
    });
  }
  // Locked servers may be absent from /models detection. Never apply their key prompt to
  // another server of the same engine on a different port.
  for (const p of snapshot.presence?.engines ?? []) {
    if (!p.base_url || p.server !== "locked") continue;
    const loc = locationOf(p.base_url);
    const key = p.kind + "/" + loc.id;
    // Presence can survive a failed refresh. A fresh model list rules out a locked endpoint.
    if (servers.get(key)?.models.length) continue;
    servers.set(key, {
      key, kind: p.kind, label: t("{name} on {address}", { name: ENGINE_NAMES[p.kind], address: loc.label }), endpoint: loc.endpoint, local: loc.local,
      locked: true, running: true, version: p.version, models: [],
    });
  }
  return [...servers.values()];
}

function diagnosis(server: Server, context = 0) {
  const has = (state: State) => server.models.some(m => m.state === state);
  if (!server.endpoint) return [msg("Unverified address"), msg("Check this server's address in Settings.")];
  if (server.locked) return [msg("Key required"), server.local
    ? msg("Review the key for this exact server before trying again.")
    : msg("This address is outside the local loopback interface. Verify the server before sharing an API key.")];
  if (!server.running) return [msg("No response"), msg("Start the server or check the configured port.")];
  if (!server.local) return [msg("Network server"), msg("This address is outside the local loopback interface. Verify where prompts go.")];
  if (server.models.some(m => m.state === "Loaded" && (!context || (m.context ?? 0) >= context))) {
    return [msg("Local chat loaded"), msg("The server reports a loaded chat model. No prompt was sent.")];
  }
  if (has(msg("Loaded"))) return [msg("No local model meets this context"), msg("Check the reported context or load a model with enough space. Unknown limits do not qualify.")];
  if (has(msg("Failed"))) return [msg("Model load failed"), msg("Inspect Engine status and the server console for the first error.")];
  if (has(msg("Loading"))) return [msg("Still loading"), msg("Wait for the next status check.")];
  if (has(msg("Available"))) return [msg("No local chat loaded"), msg("Use Models to load a chat model. Some engines load it on the first request.")];
  if (has(msg("Remote model"))) return [msg("No local chat listed"), msg("Listed remote models may send prompts off this device.")];
  if (has(msg("Embedding"))) return [msg("Embedding models only"), msg("Embeddings cannot answer chat prompts.")];
  return [msg("No models listed"), msg("Check the engine's model library and server settings.")];
}

function describe(m: Model) {
  return [m.state, m.context ? t("{context} tokens", { context: m.context }) : t("unknown context"), m.quant].filter(Boolean).join(", ");
}

function changes(before: Server[], current: Server[]) {
  const old = new Map(before.map(s => [s.key, s]));
  const groups: { server: Server; notes: string[] }[] = [];
  for (const s of current) {
    const b = old.get(s.key);
    old.delete(s.key);
    if (!b) { groups.push({ server: s, notes: [t("Newly detected.")] }); continue; }
    const notes: string[] = [];
    if (b.version !== s.version) notes.push(t("Version changed from {version} to {version2}.", { version: b.version || t("unknown"), version2: s.version || t("unknown") }));
    if (diagnosis(b)[0] !== diagnosis(s)[0]) notes.push(`${t(diagnosis(b)[0])} → ${t(diagnosis(s)[0])}`);
    if (!b.locked && !s.locked && b.running && s.running) {
      const models = new Map(b.models.map(m => [m.id, m]));
      for (const m of s.models) {
        const was = models.get(m.id);
        if (!was) notes.push(t("New model · {id} · {m}", { id: modelLabel(m.id), m: describe(m) }));
        else if (describe(was) !== describe(m)) notes.push(`${modelLabel(m.id)} · ${describe(was)} → ${describe(m)}`);
        models.delete(m.id);
      }
      for (const m of models.values()) notes.push(t("No longer listed · {id}", { id: modelLabel(m.id) }));
    }
    if (notes.length) groups.push({ server: s, notes });
  }
  for (const server of old.values()) groups.push({ server, notes: [t("No longer detected.")] });
  return groups;
}

/** Allow only static names/statuses and counts. No server-supplied text belongs in the report. */
function reportFor(servers: Server[], snapshot: EngineSnapshot) {
  return [
    t("Anvil server status"),
    t("Servers detected: {servers}", { servers: servers.length }),
    ...servers.map(s => {
      const states = new Map<State, number>();
      for (const m of s.models) states.set(m.state, (states.get(m.state) ?? 0) + 1);
      const counts = [...states].map(([state, count]) => `${state} ${count}`);
      const name = Object.prototype.hasOwnProperty.call(ENGINE_NAMES, s.kind) ? ENGINE_NAMES[s.kind] : t("Unknown engine");
      return [name, diagnosis(s)[0], ...counts].join(" · ");
    }),
    snapshot.runs ? t("Crashed runs: {state}", { state: snapshot.runs.filter(r => r.state === "crashed").length }) : t("Run history unavailable"),
  ].join("\n");
}

function ServerCard({ server, minimum, onKey }: { server: Server; minimum: number; onKey: (s: Server) => void }) {
  const [status, help] = diagnosis(server, minimum);
  return (
    <section className="engine-check" aria-label={server.label}>
      <div className="row">
        <strong>{server.label}</strong>
        <Badge tone={status === "Local chat loaded" ? "ok" : "warn"}>{t(status)}</Badge>
        {server.version && <span className="small muted">{server.version}</span>}
      </div>
      <p className="small subtle">{t(help)}</p>
      {server.locked && server.endpoint && <Button size="sm" onClick={() => onKey(server)}>{t("Review API key")}</Button>}
      {server.models.length > 0 && (
        <TableWrap maxHeight={245}>
          <table aria-label={t("Models on {label}", { label: server.label })}>
            <thead><tr><th>{t("Model")}</th><th>{t("Status")}</th><th>{t("Context")}</th><th>{t("Quantization")}</th></tr></thead>
            <tbody>{server.models.map((m, i) => (
              <tr key={i}>
                <td>{modelLabel(m.id)}</td>
                <td>{t(m.state)}{m.state === "Failed" && m.exit != null ? t(" (exit {exit})", { exit: m.exit }) : ""}</td>
                <td>{m.context ?? t("Unknown")}</td>
                <td>{m.quant ?? t("Unknown")}</td>
              </tr>
            ))}</tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

export function ServerDiagnosis({ snapshot, baseline, onCapture, onKey, onClose }: {
  snapshot: EngineSnapshot;
  baseline: Capture | null;
  onCapture: (value: Capture | null) => void;
  onKey: (kind: EngineKind, base: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"servers" | "report" | "changes">("servers");
  const [filter, setFilter] = useState("");
  const [context, setContext] = useState("");
  const stale = !!snapshot.error || snapshot.detected === null;
  const servers = observe(snapshot);
  const minimum = Math.max(0, Math.ceil(Number(context)) || 0);
  const matched = servers.filter(s => !filter || (diagnosis(s, minimum)[0] === "Local chat loaded") === (filter === "ready"));
  const delta = tab === "changes" && baseline ? changes(baseline.servers, servers) : [];
  const report = reportFor(servers, snapshot);
  return (
    <Modal title={t("Diagnose servers")} width={880} onClose={onClose} className="engine-tools">
      <div className="stack">
        <div className="row">
          <Button size="sm" aria-pressed={tab === "servers"} onClick={() => setTab("servers")}>{t("Servers")}</Button>
          {baseline && <Button size="sm" disabled={stale} aria-pressed={tab === "changes"} onClick={() => setTab("changes")}>{t("Changes")}</Button>}
          <Button size="sm" disabled={stale} aria-pressed={tab === "report"} onClick={() => setTab("report")}>{t("Support report")}</Button>
          <Button size="sm" disabled={stale || snapshot.refreshing} onClick={() => {
            onCapture({ at: Date.now(), servers });
            setTab("changes");
          }}>{baseline ? t("Replace baseline") : t("Capture baseline")}</Button>
          {baseline && <Button size="sm" variant="ghost" onClick={() => { onCapture(null); setTab("servers"); }}>{t("Clear baseline")}</Button>}
        </div>
        {stale ? <Notice tone="warn">{snapshot.error ? t("Detection failed. Refresh Engines before checking again.") : t("Detecting servers…")}</Notice>
        : tab === "report" ? (
          <div className="engine-plan stack">
            <p>{t("All detected servers, regardless of filters. Only standard engine names, issue labels and counts are included. Review before copying.")}</p>
            <label>{t("Report preview")}<textarea readOnly spellCheck={false} rows={8} value={report} /></label>
            <CopyReviewed text={report} key={report} label={t("Copy report")} />
          </div>
        ) : tab === "changes" && baseline ? (
          <>
            <p className="small subtle">{t("Compared with {toLocaleTimeString}. Leave this dialog to make changes. The baseline stays in memory until you leave Engines.", { toLocaleTimeString: new Date(baseline.at).toLocaleTimeString() })}</p>
            {delta.length === 0 && <p role="status">{t("No changes since capture.")}</p>}
            {delta.map(({ server, notes }) => (
              <section key={server.key} className="engine-check">
                <strong>{server.label}</strong>
                <ul>{notes.map((note, i) => <li key={i}>{note}</li>)}</ul>
              </section>
            ))}
          </>
        ) : (
          <>
            <div className="engine-filters">
              <Select label={t("Show servers")} value={filter} onChange={e => setFilter(e.target.value)}>
                <option value="">{t("All servers")}</option>
                <option value="ready">{t("Local chat loaded")}</option>
                <option value="attention">{t("Needs review")}</option>
              </Select>
              <TextInput label={t("Minimum loaded context")} type="number" min={0} step={1} placeholder={t("Any size")} value={context} onChange={e => setContext(e.target.value)} />
            </div>
            {!matched.length && <p>{servers.length ? t("No servers match.") : t("No servers detected. Launch an installed engine or check the server settings.")}</p>}
            {matched.map(s => <ServerCard server={s} key={s.key} minimum={minimum} onKey={() => { if (s.endpoint) onKey(s.kind, s.endpoint); }} />)}
          </>
        )}
      </div>
    </Modal>
  );
}
