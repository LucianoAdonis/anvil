import { msg, rich, t } from "../../lib/i18n";
import { FromData, fromData } from "../../lib/fromData";
import { useState } from "react";
import type { CatalogEntry, EngineKind, EngineStatus, InstallPlan } from "../../lib/api";
import { VERSIONED } from "../../lib/engineUpdates";
import { Button, Modal, Notice, Select, TableWrap, TextInput } from "../ui";
import { MODEL_OPS_KINDS } from "./EngineModels";
import "./engineTools.css";

const platforms = { windows: msg("Windows"), macos: "macOS", linux: msg("Linux") };
export type Platform = keyof typeof platforms;
const methods = { release: msg("Release download"), command: msg("Installer command"), manual: msg("Manual setup") };
const method = (plan: InstallPlan) => plan.release || plan.managed ? "release" : plan.command?.length ? "command" : "manual";
const names = (entry: CatalogEntry) => entry.info.platforms.map(p => t(platforms[p])).join(", ") || t("Unknown");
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
      {status === "copied" && <span role="status">{t("Copied.")}</span>}
      {status === "failed" && <span role="alert">{t("Clipboard unavailable. Copy the preview manually.")}</span>}
    </div>
  );
}

export function SetupPlan({ entry, os }: { entry: CatalogEntry; os: Platform | null }) {
  const { info, plan } = entry;
  const command = os && plan.command?.length ? shellPreview(plan.command, os) : null;
  return (
    <div className="engine-plan stack">
      <p><FromData text={plan.summary} /></p>
      <div className="small">{rich("Official source {b}", { b: <code>{plan.official_url}</code> })}</div>
      {plan.release && <div className="small">{rich("Release repository {planrelease}", { planrelease: <code>{plan.release}</code> })}</div>}
      {info.connect_note && <p><FromData text={info.connect_note} /></p>}
      {plan.notes?.length ? <ul>{plan.notes.map((note, i) => <li key={i}><FromData text={note} /></li>)}</ul> : null}
      {!os ? <Notice tone="warn">{t("The host platform is unknown. Verify the official installation instructions.")}</Notice>
        : !supported(entry, os) ? <Notice tone="warn">{t("This engine is listed for another operating system.")}</Notice>
        : plan.command?.length && plan.managed ? (
          <>
            <p>{t("Anvil runs this script from its verified download folder. Review the arguments here.")}</p>
            <pre>{JSON.stringify(plan.command)}</pre>
          </>
        ) : plan.command?.length ? command ? (
          <>
            <label>{os === "windows" ? t("PowerShell command") : t("POSIX shell command")}
              <textarea spellCheck={false} readOnly rows={3} value={command} />
            </label>
            <CopyReviewed text={command} key={command} label={t("Copy command")} />
          </>
        ) : <Notice tone="warn">{t("Anvil cannot safely format this command. Check the official instructions.")}</Notice>
        : plan.manual ? <div><p>{t("Manual instructions from the catalog")}</p><pre>{plan.manual}</pre></div>
        : (plan.managed || plan.release) && <p>{t("The installer downloads an official release directly. There is no shell command.")}</p>}
    </div>
  );
}

function Compare({ choices, online, onInspect }: {
  choices: CatalogEntry[]; online: Set<EngineKind>; onInspect: (id: EngineKind) => void;
}) {
  const fields: [string, (c: CatalogEntry) => string][] = [
    [t("On this PC"), c => online.has(c.info.kind) ? t("Answering") : c.installation.installed ? t("Installed") : t("Not detected")],
    [t("Platforms"), names],
    [t("License"), c => c.info.license],
    [t("Setup"), c => t(methods[method(c.plan)])],
    [t("Source"), c => c.plan.release || c.plan.official_url],
    [t("Server"), c => c.info.can_launch ? t("Launch in Anvil") : t("Connect only")],
    [t("Manage models"), c => MODEL_OPS_KINDS.includes(c.info.kind) ? t("In Anvil") : t("Through the engine")],
    [t("Local versions"), c => VERSIONED.includes(c.info.kind) ? t("Switch in Anvil") : t("Through the engine")],
    [t("Fit for this PC"), c => fromData(c.reason ?? "") || t("No recommendation")],
    [t("Notes"), c => [c.info.untested ? t("Untested in Anvil.") : "", fromData(c.info.connect_note || c.info.tagline)].filter(Boolean).join(" ")],
  ];
  return (
    <TableWrap>
      <table aria-label={t("Engine comparison")} className="engine-comparison">
        <thead><tr><th>{t("Engine")}</th>{choices.map(c => <th key={c.info.kind}>{c.info.name}</th>)}</tr></thead>
        <tbody>
          {fields.map(([label, read]) => (
            <tr key={label}><th scope="row">{label}</th>{choices.map(c => <td key={c.info.kind}>{read(c)}</td>)}</tr>
          ))}
          <tr><th>{t("Instructions")}</th>{choices.map(c =>
            <td key={c.info.kind}><Button size="sm" onClick={() => onInspect(c.info.kind)}>{t("Setup for {name}", { name: c.info.name })}</Button></td>)}</tr>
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
    <Modal title={t("Choose engines")} width={940} className="engine-tools" onClose={onClose}>
      <div className="stack">
        <div className="row">
          <Button size="sm" aria-pressed={!detail && !compare} onClick={() => { setInspect(null); setCompare(false); }}>{t("Browse")}</Button>
          <Button size="sm" disabled={choices.length < 2} aria-pressed={compare && !detail}
            onClick={() => { setInspect(null); setCompare(true); }}>{t("Compare ({choices})", { choices: choices.length })}</Button>
          <span className="small muted">{t("Select up to three engines. This view never runs an installer.")}</span>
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
              <TextInput label={t("Search engines")} data-autofocus type="search" value={filters.query} placeholder={t("Name or alias")}
                onChange={e => set({ ...filters, query: e.target.value })} />
              <Select label={t("Platform")} value={filters.platform} onChange={e => set({ ...filters, platform: e.target.value })}>
                <option value="host">{os ? t("This PC ({os})", { os: t(platforms[os]) }) : t("This PC (unknown)")}</option>
                <option value="">{t("All systems")}</option>
                {Object.entries(platforms).map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}
              </Select>
              <Select label={t("Installation method")} value={filters.method} onChange={e => set({ ...filters, method: e.target.value })}>
                <option value="">{t("All methods")}</option>
                {Object.entries(methods).map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}
              </Select>
              <Select label={t("Availability")} value={filters.availability} onChange={e => set({ ...filters, availability: e.target.value })}>
                <option value="">{t("Any status")}</option>
                <option value="installed">{t("Installed")}</option>
                <option value="running">{t("Answering")}</option>
                <option value="launch">{t("Can launch")}</option>
                <option value="connect">{t("Connect only")}</option>
              </Select>
              <Select label={t("License")} value={filters.license} onChange={e => set({ ...filters, license: e.target.value })}>
                <option value="">{t("All licenses")}</option>
                {licenses.map(id => <option key={id}>{id}</option>)}
              </Select>
            </div>
            <div className="row">
              <span role="status">{matches.length ? t("{matches} of {catalog} engines", { matches: matches.length, catalog: catalog.length }) : t("No engines match.")}</span>
              <Button size="sm" variant="ghost" onClick={() => set(initial)}>{t("Reset filters")}</Button>
              {chosen.length > 0 && <Button size="sm" variant="ghost" onClick={() => setChosen([])}>{t("Clear selection")}</Button>}
            </div>
            <ul className="engine-options">
              {matches.map(c => {
                const { kind, name } = c.info;
                const checked = chosen.includes(kind);
                return (
                  <li key={kind}>
                    <label>
                      <input type="checkbox" aria-label={t("Compare {name}", { name })} checked={checked} disabled={!checked && choices.length >= 3}
                        onChange={() => setChosen(checked ? chosen.filter(id => id !== kind) : [...chosen, kind])} />
                      <strong>{name}</strong>
                    </label>
                    <div className="small">
                      <FromData text={c.info.tagline} />
                      <p className="subtle">{t(methods[method(c.plan)])} · {c.info.license} · {names(c)}{c.info.untested && <> · {t("Untested")}</>}</p>
                    </div>
                    <Button size="sm" aria-label={t("Setup for {name}", { name })} onClick={() => setInspect(kind)}>{t("Setup")}</Button>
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
