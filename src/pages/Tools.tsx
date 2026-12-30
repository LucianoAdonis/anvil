// Tools: MCP servers that give local models web search, browsing, files, git, memory and more.
// Catalog (data/tools.json), the user's setup (<Anvil home>/tools.json), prerequisites, install
// and test, configs for other apps, skills, and a tryout of Anvil's own tool loop.
// Nothing runs without a click, and every command is shown first.
import { fromData } from "../lib/fromData";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  toolsApi,
  type McpClientId,
  type McpClientInfo,
  type McpTestReport,
  type SkillsView,
  type ToolInstallOutcome,
  type ToolInstallPlan,
  type ToolLaunchPreview,
  type ToolPrereq,
  type ToolServerEntry,
  type ToolServerSetting,
  type ToolsView,
} from "../lib/api";
import { errorText } from "../lib/format";
import { useExperience } from "../lib/experience";
import { Button, EmptyState, Icon, Modal, Notice, PageHeader, Section, SegmentedControl, Skeleton, Toggle, useToast } from "../components/ui";
import { McpClientConfig } from "../components/tools/McpClientConfig";
import { blankSetting, RISK_TEXT, ServerCard, ServerDrawer } from "../components/tools/ServerSetup";
import { SkillsSection } from "../components/tools/Skills";
import { ReceiptContext, SaveHistory, type Receipt } from "../components/integrations/ConfigFile";
import { ToolInventory } from "../components/tools/ToolInventory";
import { ToolAccess } from "../components/tools/ToolAccess";
import { FILTERS, accessRows, matchesSetup, missingRuntime } from "../components/tools/access";
import { TryTools } from "../components/tools/TryTools";
import { t } from "../lib/i18n";

function Prereqs({ list }: { list: ToolPrereq[] | null }) {
  if (!list) return <Skeleton height={36} />;
  return (
    <div className="tools-prereqs" aria-label={t("Prerequisites")}>
      {list.map((p) => (
        <span key={p.program} className="tools-prereq" title={p.path ?? undefined}>
          <Icon name={p.found ? "check" : "x"} size={13} />
          <strong>{p.label}</strong>
          {p.found ? <span className="muted">{p.version ?? t("found")}</span> : <a href={p.install_url} target="_blank" rel="noreferrer">{t("Get it")}</a>}
        </span>
      ))}
    </div>
  );
}

function InstallDialog({ entry, onClose }: { entry: ToolServerEntry; onClose: () => void }) {
  const [plan, setPlan] = useState<ToolInstallPlan | null>(null);
  const [out, setOut] = useState<ToolInstallOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    toolsApi.installPlan(entry.id).then(next => {
      if (next.id !== entry.id || (next.command && !next.line)) throw new Error(t("Cannot verify this install preview."));
      setPlan(next);
    }).catch((e) => setError(errorText(e)));
  }, [entry.id]);
  return (
    <Modal
      title={t("Install {name}", { name: entry.name })}
      onClose={onClose}
      width={600}
      footer={
        <>
          <Button onClick={onClose}>{out ? t("Close") : t("Cancel")}</Button>
          {plan?.command && !out && (
            <Button
              variant="primary"
              icon="download"
              loading={busy}
              disabled={plan.missing.length > 0}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  setOut(await toolsApi.install(entry.id));
                } catch (e) {
                  setError(errorText(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t("Run this command")}
            </Button>
          )}
        </>
      }
    >
      <div className="stack">
        {!plan && !error && <Skeleton height={60} />}
        {plan && (
          plan.line ? (
            <>
              <p className="small" style={{ margin: 0 }}>{t("Anvil runs exactly this, for your user only, with no administrator rights:")}</p>
              <pre className="console">{plan.line}</pre>
              <p className="small muted" style={{ margin: 0 }}>{plan.note}</p>
            </>
          ) : (
            <Notice tone="info">{entry.runtime === "deno" ? t("Nothing to install ahead: Deno fetches it on the first start.") : t("Nothing to install ahead: the runtime fetches it on the first start.")}</Notice>
          )
        )}
        {plan && plan.missing.length > 0 && <Notice tone="warn">{t("Install {missing} first (see Prerequisites).", { missing: plan.missing.join(", ") })}</Notice>}
        {out && (
          <>
            <Notice tone={out.ok ? "success" : "error"}>{out.ok ? t("Installed.") : t("The command failed.")}</Notice>
            {out.output.length > 0 && <pre className="console">{out.output.join("\n")}</pre>}
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Modal>
  );
}

function TestDialog({ entry, onClose }: { entry: ToolServerEntry; onClose: () => void }) {
  const [preview, setPreview] = useState<ToolLaunchPreview | null>(null);
  const [report, setReport] = useState<McpTestReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    toolsApi.launchPreview(entry.id).then((p) => {
      if (!p.revision || !p.line || p.id !== entry.id) throw new Error(t("The preview changed. Close and try again."));
      setPreview(p);
    }).catch((e) => setError(errorText(e)));
  }, [entry.id]);
  return (
    <Modal
      title={t("Test {name}", { name: entry.name })}
      onClose={onClose}
      width={640}
      footer={
        <>
          <Button onClick={onClose}>{t("Close")}</Button>
          <Button variant="primary" icon="play" loading={busy} disabled={!preview} onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              if (!preview) return;
              setReport(null);
              const response = await toolsApi.test(entry.id, preview.revision);
              if (response.id !== entry.id) throw new Error(t("The server response did not match the preview."));
              if (response.ok && response.approval.length !== response.tools.length) throw new Error(t("Incomplete permission report."));
              setReport(response);
            } catch (e) {
              setPreview(null);
              setError(errorText(e));
            } finally {
              setBusy(false);
            }
          }}>
            {report ? t("Test again") : t("Start and list tools")}
          </Button>
        </>
      }
    >
      <div className="stack">
        {preview && (
          <>
            <p className="small" style={{ margin: 0 }}>{t("Anvil starts this, asks it for its tools over MCP, then stops it:")}</p>
            <pre className="console">{preview.line}</pre>
            {preview.network !== "local" && <Notice tone="warn">{t("This server can reach other computers. Starting a server can run its own code even before a tool is called.")}</Notice>}
            {preview.env.length > 0 && <p className="small muted" style={{ margin: 0 }}>{t("With {env} set.", { env: preview.env.join(", ") })}</p>}
            <p className="small muted" style={{ margin: 0 }}>{t("The first start can take a minute while {runtime} downloads the package.", { runtime: entry.runtime })}</p>
          </>
        )}
        {report && (
          report.ok ? (
            <>
              <Notice tone="success">
                {report.tools.length === 1 ? t("{name} {version} answered over MCP {protocol} in {seconds} s with {n} tool.", { name: report.server?.name ?? entry.name, version: report.server?.version ?? "", protocol: report.server?.protocol ?? "", seconds: report.seconds.toFixed(1), n: report.tools.length }) : t("{name} {version} answered over MCP {protocol} in {seconds} s with {n} tools.", { name: report.server?.name ?? entry.name, version: report.server?.version ?? "", protocol: report.server?.protocol ?? "", seconds: report.seconds.toFixed(1), n: report.tools.length })}
              </Notice>
              <ToolInventory report={report} exceptions={preview?.exceptions ?? []} />
            </>
          ) : (
            <Notice tone="error">{report.error}</Notice>
          )
        )}
        {report && report.stderr.length > 0 && (
          <details>
            <summary className="small">{t("Server output ({n} lines)", { n: report.stderr.length })}</summary>
            <p className="small">{t("Output can contain personal information. Review it before sharing.")}</p>
            <pre className="console">{report.stderr.join("\n")}</pre>
          </details>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Modal>
  );
}

type Dialog = { kind: "configure" | "install" | "test"; entry: ToolServerEntry; enabling?: boolean } | null;

export default function Tools() {
  const notify = useToast();
  const { showGuidance } = useExperience();
  const [view, setView] = useState<ToolsView | null>(null);
  const [prereqs, setPrereqs] = useState<ToolPrereq[] | null>(null);
  const [skills, setSkills] = useState<SkillsView | null>(null);
  const [clients, setClients] = useState<McpClientInfo[]>([]);
  const [client, setClient] = useState<McpClientId>("lm-studio");
  const [group, setGroup] = useState("all");
  const [query, setQuery] = useState("");
  const [localOnly, setLocalOnly] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const [risk, setRisk] = useState("");
  const [runtime, setRuntime] = useState("");
  const [setup, setSetup] = useState<keyof typeof FILTERS>("all");
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const loadSkills = useCallback(() => {
    toolsApi.skills().then(setSkills).catch((e) => setError(errorText(e)));
  }, []);

  useEffect(() => {
    toolsApi.view().then(setView).catch((e) => setError(errorText(e)));
    toolsApi.prereqs().then(setPrereqs).catch(() => setPrereqs([]));
    toolsApi.clients().then(setClients).catch(() => {});
    loadSkills();
  }, [loadSkills]);

  const rows = useMemo(() => view ? accessRows(view, prereqs) : [], [view, prereqs]);
  const row = (id: string) => rows.find(r => r.id === id);
  const enabled = useMemo(() => rows.filter(r => r.ready).map(r => r.id), [rows]);

  async function change(op: () => Promise<ToolsView>) {
    if (pending.current) throw new Error(t("A settings change is already in progress."));
    pending.current = true;
    setBusy(true);
    try {
      const next = await op();
      setView(next);
      setError(null);
      setRev(r => r + 1);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function save(setting: ToolServerSetting) {
    if (!view) throw new Error(t("Reload settings before saving."));
    await change(() => toolsApi.settingSave(setting, view.revision));
    notify({ tone: "ok", title: t("Server settings saved"), text: t("External apps keep their existing settings until you change them.") });
  }

  async function toggle(entry: ToolServerEntry, on: boolean) {
    if (on) {
      setDialog({ kind: "configure", entry, enabling: true });
      return;
    }
    const existing = row(entry.id)?.setting;
    if (!existing) return;
    try {
      await save({ ...existing, enabled: false });
    } catch (e) {
      notify({ tone: "bad", title: t("Could not save"), text: errorText(e) });
    }
  }

  const servers = (view?.catalog.servers ?? []).filter(s =>
    (group === "all" || s.group === group)
    && (!localOnly || (row(s.id)?.network ?? s.network) === "local")
    && (!runtime || s.runtime === runtime)
    && (!risk || s.risk === risk)
    && matchesSetup(setup, s, row(s.id), prereqs)
    && (!query.trim() || [s.name, s.summary, fromData(s.summary), s.id, s.publisher, ...s.env.map(v => v.name)].some(h => h.toLowerCase().includes(query.trim().toLowerCase()))));

  const groups = view?.catalog.groups ?? [];
  return (
    <div className="page">
      <PageHeader
        title={t("Tools")}
        description={showGuidance ? t("MCP servers give a local model tools: web search, reading pages, a browser, files, git, memory, databases and code sandboxes. Review access here, use them in Chat or generate settings for other apps.") : undefined}
      />
      {error && <Notice tone="error">{error}</Notice>}
      <Section title={t("Access and permissions")}>
        <div className="stack">
          {view && <ToolAccess key={view.revision} rows={rows} revision={view.revision} skills={skills?.skills}
            busy={busy} change={change} configure={entry => setDialog({ kind: "configure", entry })} />}
          <div className="row">
            <Button size="sm" icon="refresh" disabled={!!dialog} loading={busy} onClick={() =>
              void change(toolsApi.view).then(loadSkills, e => setError(errorText(e)))
            }>{t("Reload settings")}</Button>
            <span className="small muted">{t("Reload changes made outside Anvil without starting a server.")}</span>
          </div>
        </div>
      </Section>

      <Section title={t("Prerequisites")} hint={t("Servers run with Node.js (npx), uv (uvx) or Docker. Anvil checks; it never installs these for you.")}>
        <Prereqs list={prereqs} />
      </Section>

      <Section
        title={t("Catalog")}
        hint={view ? view.home.includes("\\") ? t("{n} servers, each checked against its source on {checked}. {n2} enabled. Your setup is saved in {home}\\tools.json.", { n: view.catalog.servers.length, checked: view.catalog.checked, n2: rows.filter(r => r.setting.enabled).length, home: view.home }) : t("{n} servers, each checked against its source on {checked}. {n2} enabled. Your setup is saved in {home}/tools.json.", { n: view.catalog.servers.length, checked: view.catalog.checked, n2: rows.filter(r => r.setting.enabled).length, home: view.home }) : undefined}
      >
        <div className="row tool-filters" style={{ marginBottom: 12 }}>
          <input aria-label={t("Search tools")} placeholder={t("Search tools")} value={query} onChange={(e) => setQuery(e.target.value)} style={{ flex: "1 1 200px" }} />
          <select aria-label={t("Group")} value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="all">{t("All groups")}</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{fromData(g.name)}</option>)}
          </select>
          <select aria-label={t("Setup status")} value={setup} onChange={e => setSetup(e.target.value as keyof typeof FILTERS)}>
            {Object.entries(FILTERS).map(([id, name]) => <option key={id} value={id}>{t(name)}</option>)}
          </select>
          <select aria-label={t("Tool risk")} value={risk} onChange={e => setRisk(e.target.value)}>
            <option value="">{t("All capabilities")}</option>
            {Object.entries(RISK_TEXT).map(([id,name]) => <option key={id} value={id}>{t(name)}</option>)}
          </select>
          <select aria-label={t("Tool runtime")} value={runtime} onChange={e => setRuntime(e.target.value)}>
            <option value="">{t("All runtimes")}</option>
            {[...new Set(view?.catalog.servers.map(s => s.runtime))].map(id => <option key={id} value={id}>{id}</option>)}
          </select>
          <Toggle label={t("Local only")} checked={localOnly} onChange={(e) => setLocalOnly(e.target.checked)} />
          {(query || group !== "all" || localOnly || setup !== "all" || risk || runtime) && <>
            <span className="small muted" role="status">{t("{n} matching", { n: servers.length })}</span>
            <Button size="sm" variant="ghost" onClick={() => { setGroup("all"); setLocalOnly(false); setQuery(""); setSetup("all"); setRisk(""); setRuntime(""); }}>{t("Clear filters")}</Button>
          </>}
        </div>
        {!view ? (
          <Skeleton height={240} />
        ) : servers.length === 0 ? (
          <EmptyState icon="search" title={t("No server matches")} />
        ) : (
          groups.filter((g) => servers.some((s) => s.group === g.id)).map((g) => (
            <div key={g.id} className="stack" style={{ marginBottom: 16 }}>
              <h3 className="card-title-sm" style={{ margin: 0 }}>{fromData(g.name)}</h3>
              {showGuidance && <p className="small muted" style={{ margin: 0 }}>{fromData(g.description)}</p>}
              <div className="tools-grid">
                {servers.filter((s) => s.group === g.id).map((s) => (
                  <Fragment key={s.id}>
                    <ServerCard
                      entry={row(s.id) ? { ...s, network: row(s.id)!.network } : s}
                      busy={busy}
                      missing={missingRuntime(s, prereqs)}
                      setting={row(s.id)?.setting ?? null}
                      problems={view.problems[s.id] ?? []}
                      onToggle={(on) => void toggle(s, on)}
                      onConfigure={() => setDialog({ kind: "configure", entry: s })}
                      onInstall={() => setDialog({ kind: "install", entry: s })}
                      onTest={() => setDialog({ kind: "test", entry: s })}
                    />
                    {(view.warnings?.[s.id] ?? []).map((w) => (
                      <div key={w} className="tools-grid-note"><Notice tone="warn">{w}</Notice></div>
                    ))}
                  </Fragment>
                ))}
              </div>
            </div>
          ))
        )}
      </Section>

      <Section title={t("Use them in your apps")} hint={t("Generated from enabled, valid settings. Merging can preserve old server entries. Review the destination and backup before saving.")}>
        <SaveHistory receipts={receipts} />
        {clients.length > 0 && (
          <SegmentedControl label={t("App")} value={client} onChange={setClient} options={clients.map((c) => ({ id: c.id, label: c.name }))} />
        )}
        <ReceiptContext.Provider value={receipt => setReceipts(list => [receipt, ...list])}>
          <McpClientConfig key={`${client}-${rev}`} client={client} heading={false} />
        </ReceiptContext.Provider>
      </Section>

      <Section title={t("Skills")} hint={t("Ready-made prompts and the tools they need. Pick one in Chat's settings, or copy the prompt anywhere.")}>
        {skills ? <SkillsSection skills={skills.skills} broken={skills.broken} dir={skills.dir} enabled={enabled} onChange={loadSkills} /> : <Skeleton height={120} />}
      </Section>

      <Section title={t("Try it")} hint={t("Pick the servers and review their commands before a one-off prompt. Closing this page requests a stop.")}>
        {view && <TryTools rows={rows} revision={view.revision} busy={busy} />}
      </Section>

      {dialog?.kind === "configure" && (
        <ServerDrawer entry={dialog.entry} setting={row(dialog.entry.id)?.setting ?? blankSetting(dialog.entry.id)} enabling={dialog.enabling} onSave={save} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "install" && <InstallDialog entry={dialog.entry} onClose={() => setDialog(null)} />}
      {dialog?.kind === "test" && <TestDialog entry={dialog.entry} onClose={() => setDialog(null)} />}
    </div>
  );
}
