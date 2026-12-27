// Tools: MCP servers that give local models web search, browsing, files, git, memory and more.
// Catalog (data/tools.json), the user's setup (<Anvil home>/tools.json), prerequisites, install
// and test, configs for other apps, skills, and a tryout of Anvil's own tool loop.
// Nothing runs without a click, and every command is shown first.
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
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
import { Badge, Button, EmptyState, Icon, Modal, Notice, PageHeader, Section, SegmentedControl, Skeleton, Toggle, useToast } from "../components/ui";
import { McpClientConfig } from "../components/tools/McpClientConfig";
import { blankSetting, ServerCard, ServerDrawer } from "../components/tools/ServerSetup";
import { SkillsSection } from "../components/tools/Skills";
import { TryTools } from "../components/tools/TryTools";

function Prereqs({ list }: { list: ToolPrereq[] | null }) {
  if (!list) return <Skeleton height={36} />;
  return (
    <div className="tools-prereqs" aria-label="Prerequisites">
      {list.map((p) => (
        <span key={p.program} className="tools-prereq" title={p.path ?? undefined}>
          <Icon name={p.found ? "check" : "x"} size={13} />
          <strong>{p.label}</strong>
          {p.found ? <span className="muted">{p.version ?? "found"}</span> : <a href={p.install_url} target="_blank" rel="noreferrer">Get it</a>}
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
    toolsApi.installPlan(entry.id).then(setPlan).catch((e) => setError(errorText(e)));
  }, [entry.id]);
  return (
    <Modal
      title={`Install ${entry.name}`}
      onClose={onClose}
      width={600}
      footer={
        <>
          <Button onClick={onClose}>{out ? "Close" : "Cancel"}</Button>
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
              Run this command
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
              <p className="small" style={{ margin: 0 }}>Anvil runs exactly this, for your user only, with no administrator rights:</p>
              <pre className="console">{plan.line}</pre>
              <p className="small muted" style={{ margin: 0 }}>{plan.note}</p>
            </>
          ) : (
            <Notice tone="info">Nothing to install ahead: {entry.runtime === "deno" ? "Deno" : "the runtime"} fetches it on the first start.</Notice>
          )
        )}
        {plan && plan.missing.length > 0 && <Notice tone="warn">Install {plan.missing.join(", ")} first (see Prerequisites).</Notice>}
        {out && (
          <>
            <Notice tone={out.ok ? "success" : "error"}>{out.ok ? "Installed." : "The command failed."}</Notice>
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
      if (!p.revision || p.id !== entry.id) throw new Error("The preview changed. Close and try again.");
      setPreview(p);
    }).catch((e) => setError(errorText(e)));
  }, [entry.id]);
  return (
    <Modal
      title={`Test ${entry.name}`}
      onClose={onClose}
      width={640}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" icon="play" loading={busy} disabled={!preview} onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              if (!preview) return;
              const response = await toolsApi.test(entry.id, preview.revision);
              if (response.id !== entry.id) throw new Error("The server response did not match the preview.");
              setReport(response);
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy(false);
            }
          }}>
            {report ? "Test again" : "Start and list tools"}
          </Button>
        </>
      }
    >
      <div className="stack">
        {preview && (
          <>
            <p className="small" style={{ margin: 0 }}>Anvil starts this, asks it for its tools over MCP, then stops it:</p>
            <pre className="console">{preview.line}</pre>
            {preview.env.length > 0 && <p className="small muted" style={{ margin: 0 }}>With {preview.env.join(", ")} set.</p>}
            <p className="small muted" style={{ margin: 0 }}>The first start can take a minute while {entry.runtime} downloads the package.</p>
          </>
        )}
        {report && (
          report.ok ? (
            <>
              <Notice tone="success">
                {report.server?.name ?? entry.name} {report.server?.version ?? ""} answered over MCP {report.server?.protocol} in {report.seconds.toFixed(1)} s with {report.tools.length} tool{report.tools.length === 1 ? "" : "s"}.
              </Notice>
              <ul className="tool-list" aria-label="Tools">
                {report.tools.map((t) => (
                  <li key={t.name}>
                    <code className="mono">{t.name}</code>
                    {t.hints.read_only === true && <> <Badge tone="ok">read-only</Badge></>}
                    {t.description && <span className="muted"> {t.description.split("\n")[0].slice(0, 160)}</span>}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <Notice tone="error">{report.error}</Notice>
          )
        )}
        {report && report.stderr.length > 0 && (
          <details>
            <summary className="small">Server output ({report.stderr.length} lines)</summary>
            <pre className="console">{report.stderr.join("\n")}</pre>
          </details>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Modal>
  );
}

type Dialog = { kind: "configure" | "install" | "test"; entry: ToolServerEntry } | null;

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

  const loadSkills = useCallback(() => {
    toolsApi.skills().then(setSkills).catch((e) => setError(errorText(e)));
  }, []);

  useEffect(() => {
    toolsApi.view().then(setView).catch((e) => setError(errorText(e)));
    toolsApi.prereqs().then(setPrereqs).catch(() => setPrereqs([]));
    toolsApi.clients().then(setClients).catch(() => {});
    loadSkills();
  }, [loadSkills]);

  const settingOf = useCallback((id: string) => view?.config.servers.find((s) => s.id === id) ?? null, [view]);
  const enabled = useMemo(() => (view?.config.servers ?? []).filter((s) => s.enabled).map((s) => s.id), [view]);

  async function save(setting: ToolServerSetting) {
    if (!view) throw new Error("Reload settings before saving.");
    const next = await toolsApi.settingSave(setting, view.revision);
    setView(next);
    setRev((r) => r + 1);
  }

  async function toggle(entry: ToolServerEntry, on: boolean) {
    try {
      await save({ ...(settingOf(entry.id) ?? blankSetting(entry.id)), enabled: on });
      if (on) notify({ tone: "ok", title: `${entry.name} enabled`, text: "It is in the client configs below and can be picked in Chat." });
    } catch (e) {
      notify({ tone: "bad", title: "Could not save", text: errorText(e) });
    }
  }

  const servers = (view?.catalog.servers ?? []).filter((s) =>
    (group === "all" || s.group === group)
    && (!localOnly || s.network === "local")
    && (!query.trim() || [s.name, s.summary, s.id, s.publisher].some((h) => h.toLowerCase().includes(query.trim().toLowerCase()))));

  const groups = view?.catalog.groups ?? [];
  return (
    <div className="page">
      <PageHeader
        title="Tools"
        description={showGuidance ? "MCP servers give a local model tools: web search, reading pages, a browser, files, git, memory, databases and code sandboxes. Enable them once here; Anvil writes them into LM Studio, Claude Code, OpenCode, Continue, Cline and Zed, and its own Chat can call them with your approval." : undefined}
      />
      {error && <Notice tone="error">{error}</Notice>}

      <Section title="Prerequisites" hint="Servers run with Node.js (npx), uv (uvx) or Docker. Anvil checks; it never installs these for you.">
        <Prereqs list={prereqs} />
      </Section>

      <Section
        title="Catalog"
        hint={view ? `${view.catalog.servers.length} servers, each checked against its source on ${view.catalog.checked}. ${enabled.length} enabled. Your setup is saved in ${view.home}${view.home.includes("\\") ? "\\" : "/"}tools.json.` : undefined}
      >
        <div className="row" style={{ gap: 8, marginBottom: 12 }}>
          <input aria-label="Search tools" placeholder="Search tools" value={query} onChange={(e) => setQuery(e.target.value)} style={{ flex: "1 1 200px" }} />
          <select aria-label="Group" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="all">All groups</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
          <Toggle label="Local only" checked={localOnly} onChange={(e) => setLocalOnly(e.target.checked)} />
        </div>
        {!view ? (
          <Skeleton height={240} />
        ) : servers.length === 0 ? (
          <EmptyState icon="search" title="No server matches" />
        ) : (
          groups.filter((g) => servers.some((s) => s.group === g.id)).map((g) => (
            <div key={g.id} className="stack" style={{ marginBottom: 16 }}>
              <h3 className="card-title-sm" style={{ margin: 0 }}>{g.name}</h3>
              {showGuidance && <p className="small muted" style={{ margin: 0 }}>{g.description}</p>}
              <div className="tools-grid">
                {servers.filter((s) => s.group === g.id).map((s) => (
                  <Fragment key={s.id}>
                    <ServerCard
                      entry={s}
                      setting={settingOf(s.id)}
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

      <Section title="Use them in your apps" hint="Generated from the enabled servers. Saving merges into the app's file and keeps the old one as .anvil-backup.">
        {clients.length > 0 && (
          <SegmentedControl label="App" value={client} onChange={setClient} options={clients.map((c) => ({ id: c.id, label: c.name }))} />
        )}
        <McpClientConfig key={`${client}-${rev}`} client={client} heading={false} />
      </Section>

      <Section title="Skills" hint="Ready-made prompts and the tools they need. Pick one in Chat's settings, or copy the prompt anywhere.">
        {skills ? <SkillsSection skills={skills.skills} broken={skills.broken} dir={skills.dir} enabled={enabled} onChange={loadSkills} /> : <Skeleton height={120} />}
      </Section>

      <Section title="Try it" hint="Anvil's own tool loop: the model asks for tools, Anvil runs them through MCP. Calls that write, run code or leave this PC wait for your Allow, and so does every call when the model's endpoint is not on this PC.">
        <TryTools enabled={enabled} />
      </Section>

      {dialog?.kind === "configure" && (
        <ServerDrawer entry={dialog.entry} setting={settingOf(dialog.entry.id) ?? blankSetting(dialog.entry.id)} onSave={save} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "install" && <InstallDialog entry={dialog.entry} onClose={() => setDialog(null)} />}
      {dialog?.kind === "test" && <TestDialog entry={dialog.entry} onClose={() => setDialog(null)} />}
    </div>
  );
}
