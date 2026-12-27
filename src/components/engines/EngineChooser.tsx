import { useState } from "react";
import type { CatalogEntry, EngineKind, EngineStatus, InstallPlan } from "../../lib/api";
import { VERSIONED } from "../../lib/engineUpdates";
import { Button, Modal, Notice, Select, TableWrap, TextInput } from "../ui";
import { MODEL_OPS_KINDS } from "./EngineModels";
import "./engineTools.css";

const platforms = { windows: "Windows", macos: "macOS", linux: "Linux" };
export type Platform = keyof typeof platforms;
const methods = { release: "Release download", command: "Installer command", manual: "Manual setup" };
const method = (plan: InstallPlan) => plan.release || plan.managed ? "release" : plan.command?.length ? "command" : "manual";
const names = (entry: CatalogEntry) => entry.info.platforms.map(p => platforms[p]).join(", ") || "Unknown";
const supported = (entry: CatalogEntry, platform: Platform | null) =>
  !!platform && (!entry.info.platforms.length || entry.info.platforms.includes(platform));

/** Format argv for the host's shell. Never interpret manual commands or turn file paths into commands. */
export function shellPreview(args: string[], os: Platform) {
  if (!args[0] || args.some(a => /[\p{Cc}\p{Cf}]/u.test(a))) return null;
  if (os === "windows") {
    // PowerShell can treat typographic quotes like delimiters. Embedded double quotes can also
    // be lost when arguments pass to native executables.
    if (args.some(a => /[“”‘’"„‟‚‛]/.test(a) || a === "--%")) return null;
    return "& " + args.map(a => "'" + a.replace(/'/g, "''") + "'").join(" ");
  }
  return args.map(a => "'" + a.replace(/'/g, "'\"'\"'") + "'").join(" ");
}

export function CopyReviewed({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  async function copy() {
    setStatus("copying");
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch { setStatus("failed"); }
  }
  return (
    <div className="row">
      <Button size="sm" icon="copy" disabled={status === "copying"} onClick={() => void copy()}>{label}</Button>
      {status === "copied" && <span role="status">Copied.</span>}
      {status === "failed" && <span role="alert">Clipboard unavailable. Copy the preview manually.</span>}
    </div>
  );
}

export function SetupPlan({ entry, os }: { entry: CatalogEntry; os: Platform | null }) {
  const { info, plan } = entry;
  const command = os && plan.command?.length ? shellPreview(plan.command, os) : null;
  return (
    <div className="engine-plan stack">
      <p>{plan.summary}</p>
      <div className="small">Official source <code>{plan.official_url}</code></div>
      {plan.release && <div className="small">Release repository <code>{plan.release}</code></div>}
      {info.connect_note && <p>{info.connect_note}</p>}
      {plan.notes?.length ? <ul>{plan.notes.map((note, i) => <li key={i}>{note}</li>)}</ul> : null}
      {!os ? <Notice tone="warn">The host platform is unknown. Verify the official installation instructions.</Notice>
        : !supported(entry, os) ? <Notice tone="warn">This engine is listed for another operating system.</Notice>
        : plan.command?.length && plan.managed ? (
          <>
            <p>Anvil runs this script from its verified download folder. Review the arguments here.</p>
            <pre>{JSON.stringify(plan.command)}</pre>
          </>
        ) : plan.command?.length ? command ? (
          <>
            <label>{os === "windows" ? "PowerShell command" : "POSIX shell command"}
              <textarea spellCheck={false} readOnly rows={3} value={command} />
            </label>
            <CopyReviewed text={command} key={command} label="Copy command" />
          </>
        ) : <Notice tone="warn">Anvil cannot safely format this command. Check the official instructions.</Notice>
        : plan.manual ? <div><p>Manual instructions from the catalog</p><pre>{plan.manual}</pre></div>
        : (plan.managed || plan.release) && <p>The installer downloads an official release directly. There is no shell command.</p>}
    </div>
  );
}

function Compare({ choices, online, onInspect }: {
  choices: CatalogEntry[]; online: Set<EngineKind>; onInspect: (id: EngineKind) => void;
}) {
  const fields: [string, (c: CatalogEntry) => string][] = [
    ["On this PC", c => online.has(c.info.kind) ? "Answering" : c.installation.installed ? "Installed" : "Not detected"],
    ["Platforms", names],
    ["License", c => c.info.license],
    ["Setup", c => methods[method(c.plan)]],
    ["Source", c => c.plan.release || c.plan.official_url],
    ["Server", c => c.info.can_launch ? "Launch in Anvil" : "Connect only"],
    ["Manage models", c => MODEL_OPS_KINDS.includes(c.info.kind) ? "In Anvil" : "Through the engine"],
    ["Local versions", c => VERSIONED.includes(c.info.kind) ? "Switch in Anvil" : "Through the engine"],
    ["Fit for this PC", c => c.reason || "No recommendation"],
    ["Notes", c => [c.info.untested ? "Untested in Anvil." : "", c.info.connect_note || c.info.tagline].filter(Boolean).join(" ")],
  ];
  return (
    <TableWrap>
      <table aria-label="Engine comparison" className="engine-comparison">
        <thead><tr><th>Engine</th>{choices.map(c => <th key={c.info.kind}>{c.info.name}</th>)}</tr></thead>
        <tbody>
          {fields.map(([label, read]) => (
            <tr key={label}><th scope="row">{label}</th>{choices.map(c => <td key={c.info.kind}>{read(c)}</td>)}</tr>
          ))}
          <tr><th>Instructions</th>{choices.map(c =>
            <td key={c.info.kind}><Button size="sm" onClick={() => onInspect(c.info.kind)}>Setup for {c.info.name}</Button></td>)}</tr>
        </tbody>
      </table>
    </TableWrap>
  );
}

const initial = { query: "", platform: "host", method: "", availability: "", license: "" };

export function EngineChooser({ catalog, servers, os, onClose }: {
  catalog: CatalogEntry[]; servers: EngineStatus[]; os: Platform | null; onClose: () => void;
}) {
  const [filters, set] = useState(initial);
  const [chosen, setChosen] = useState<EngineKind[]>([]);
  const [inspect, setInspect] = useState<EngineKind | null>(null);
  const [compare, setCompare] = useState(false);
  const online = new Set(servers.filter(s => s.running).map(s => s.kind));
  const licenses = [...new Set(catalog.map(c => c.info.license))].sort();
  const detail = catalog.find(c => c.info.kind === inspect);
  const choices = catalog.filter(c => chosen.includes(c.info.kind));
  const platform = filters.platform === "host" ? os : filters.platform;
  const terms = filters.query.trim().toLowerCase().split(/\s+/);
  const matches = catalog.filter(c => {
    const { info } = c;
    if (platform && info.platforms.length && !info.platforms.some(p => p === platform)) return false;
    if (filters.license && filters.license !== info.license) return false;
    if (filters.method && filters.method !== method(c.plan)) return false;
    if (filters.availability === "installed" && !c.installation.installed) return false;
    if (filters.availability === "running" && !online.has(info.kind)) return false;
    if (filters.availability === "launch" && !info.can_launch) return false;
    if (filters.availability === "connect" && info.can_launch) return false;
    const text = [info.name, info.kind, info.description, info.tagline, ...(info.also_called ?? [])].join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  });
  return (
    <Modal title="Choose engines" width={940} className="engine-tools" onClose={onClose}>
      <div className="stack">
        <div className="row">
          <Button size="sm" aria-pressed={!detail && !compare} onClick={() => { setInspect(null); setCompare(false); }}>Browse</Button>
          <Button size="sm" disabled={choices.length < 2} aria-pressed={compare && !detail}
            onClick={() => { setInspect(null); setCompare(true); }}>Compare ({choices.length})</Button>
          <span className="small muted">Select up to three engines. This view never runs an installer.</span>
        </div>
        {detail ? (
          <>
            <h3>{detail.info.name}</h3>
            <SetupPlan entry={detail} os={os} />
          </>
        ) : compare && choices.length > 1 ? (
          <Compare choices={choices} online={online} onInspect={setInspect} />
        ) : (
          <>
            <div className="engine-filters">
              <TextInput label="Search engines" data-autofocus type="search" value={filters.query} placeholder="Name or alias"
                onChange={e => set({ ...filters, query: e.target.value })} />
              <Select label="Platform" value={filters.platform} onChange={e => set({ ...filters, platform: e.target.value })}>
                <option value="host">{os ? `This PC (${platforms[os]})` : "This PC (unknown)"}</option>
                <option value="">All systems</option>
                {Object.entries(platforms).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </Select>
              <Select label="Installation method" value={filters.method} onChange={e => set({ ...filters, method: e.target.value })}>
                <option value="">All methods</option>
                {Object.entries(methods).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </Select>
              <Select label="Availability" value={filters.availability} onChange={e => set({ ...filters, availability: e.target.value })}>
                <option value="">Any status</option>
                <option value="installed">Installed</option>
                <option value="running">Answering</option>
                <option value="launch">Can launch</option>
                <option value="connect">Connect only</option>
              </Select>
              <Select label="License" value={filters.license} onChange={e => set({ ...filters, license: e.target.value })}>
                <option value="">All licenses</option>
                {licenses.map(id => <option key={id}>{id}</option>)}
              </Select>
            </div>
            <div className="row">
              <span role="status">{matches.length ? `${matches.length} of ${catalog.length} engines` : "No engines match."}</span>
              <Button size="sm" variant="ghost" onClick={() => set(initial)}>Reset filters</Button>
              {chosen.length > 0 && <Button size="sm" variant="ghost" onClick={() => setChosen([])}>Clear selection</Button>}
            </div>
            <ul className="engine-options">
              {matches.map(c => {
                const { kind, name } = c.info;
                const checked = chosen.includes(kind);
                return (
                  <li key={kind}>
                    <label>
                      <input type="checkbox" aria-label={`Compare ${name}`} checked={checked} disabled={!checked && choices.length >= 3}
                        onChange={() => setChosen(checked ? chosen.filter(id => id !== kind) : [...chosen, kind])} />
                      <strong>{name}</strong>
                    </label>
                    <div className="small">
                      {c.info.tagline}
                      <p className="subtle">{methods[method(c.plan)]} · {c.info.license} · {names(c)}{c.info.untested && " · Untested"}</p>
                    </div>
                    <Button size="sm" aria-label={`Setup for ${name}`} onClick={() => setInspect(kind)}>Setup</Button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}
