import AccessMode, { useReadMode } from "../components/community/AccessMode";
import { useEffect, useState, type ReactNode } from "react";
import type { DownloadSettings, Experience, Settings as SettingsType } from "../lib/api";
import { api, DEFAULT_DOWNLOAD_SETTINGS, stableDownloadSettings } from "../lib/api";
import { errorText } from "../lib/format";
import { EXPERIENCE_CHOICES, useExperience } from "../lib/experience";
import { RouterOptions } from "../components/engines/RouterOptions";
import { setTextSize, TEXT_SIZES, useTextSize, type TextSize } from "../lib/textSize";
import { t, useLang } from "../lib/i18n";
import { LanguageSelect } from "../components/help/LanguageSelect";
import { chooseTheme, getTheme, THEME_CHOICES, useTheme, type ThemeChoice } from "../lib/theme";
import { useUpdates } from "../lib/updates";
import { newInRelease } from "../lib/releaseNotes";
import { ReleaseNotes } from "../components/WhatsNew";
import { Badge, Button, Card, Notice, PageHeader, SegmentedControl, Toggle } from "../components/ui";
import { HelpTip } from "../components/help/HelpTip";
import { useHelp } from "../components/help/HelpContext";
import { HfAccount } from "../components/help/HfAccount";
import { TransferPanel } from "../components/help/TransferPanel";
import { WhatAnvilChanges } from "../components/help/WhatAnvilChanges";
import { DataCheck } from "../components/help/DataCheck";
import { DiagnosticsPanel } from "../components/help/DiagnosticsPanel";
import { INTENT_EVENT, takeIntent } from "../lib/intents";
import { MOD } from "../lib/shortcuts";

function SettingsSection({ title, description, children, id, lang }: { title: string; description: ReactNode; children: ReactNode; id?: string; lang?: string }) {
  return (
    <section className="settings-section" id={id} lang={lang}>
      <div className="about">
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      <div className="fields">{children}</div>
    </section>
  );
}

/** Ports typed with commas, spaces or both; anything that is not a port (1 to 65535) is dropped,
 *  and each port is kept once. */
export function parsePorts(text: string): number[] {
  const out: number[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    if (!/^\d+$/.test(part)) continue;
    const n = Number(part);
    if (n >= 1 && n <= 65535 && !out.includes(n)) out.push(n);
  }
  return out;
}

export default function SettingsPage() {
  const [loaded, setLoaded] = useState<SettingsType | null>(null);
  const [portsStr, setPortsStr] = useState("");
  const [modelDirsStr, setModelDirsStr] = useState("");
  const [buildFoldersStr, setBuildFoldersStr] = useState("");
  const [extraServersStr, setExtraServersStr] = useState("");
  const { choice: theme } = useTheme();
  const textSize = useTextSize();
  const lang = useLang();
  const [defaultSuite, setDefaultSuite] = useState("quick");
  const [defaultThinking, setDefaultThinking] = useState<"off" | "on" | "default">("off");
  const [shareResults, setShareResults] = useState(false);
  const readMode = useReadMode();
  const [communityUrl, setCommunityUrl] = useState("");
  const [updateChecks, setUpdateChecks] = useState(true);
  const [notifications, setNotifications] = useState(true);
  const [llamaRouter, setLlamaRouter] = useState(true);
  const [keepEngines, setKeepEngines] = useState(false);
  const [routerOpts, setRouterOpts] = useState<NonNullable<SettingsType["llamacpp_router_options"]>>({});
  const [llamaChannel, setLlamaChannel] = useState<"stable" | "nightly">("stable");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [dl, setDl] = useState<DownloadSettings>(DEFAULT_DOWNLOAD_SETTINGS);
  const [reloadKey, setReloadKey] = useState(0);
  const help = useHelp();
  const [version, setVersion] = useState("");
  const [home, setHome] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const updates = useUpdates();
  const experience = useExperience();

  // The level applies and saves at once. Choosing expert also turns advanced options on (see
  // saveExperience), so the toggle below follows and a later Save keeps both.
  const chooseLevel = (level: Experience) => {
    if (level === "expert" && experience.chosen !== "expert") setShowAdvanced(true);
    void experience.setLevel(level);
  };

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.settingsGet(), api.appInfo()])
      .then(([settings, appInfo]) => {
        if (cancelled) return;
        setLoaded(settings);
        setPortsStr(settings.ports.map(String).join(", "));
        setModelDirsStr(settings.model_dirs.join("\n"));
        setBuildFoldersStr((settings.llamacpp_build_folders ?? []).join("\n"));
        setExtraServersStr(settings.extra_endpoints.join("\n"));
        setDefaultSuite(settings.default_suite || "quick");
        setDefaultThinking(settings.default_thinking || "off");
        setShareResults(!!settings.share_results);
        setCommunityUrl(settings.community_url || "");
        setUpdateChecks(settings.update_checks !== false);
        setNotifications(settings.notifications !== false);
        setLlamaRouter(settings.llamacpp_router !== false);
        setKeepEngines(!!settings.keep_engines_running);
        setRouterOpts(settings.llamacpp_router_options ?? {});
        setLlamaChannel(settings.llamacpp_channel === "nightly" ? "nightly" : "stable");
        setShowAdvanced(!!settings.show_advanced);
        setDl({ ...DEFAULT_DOWNLOAD_SETTINGS, ...(settings.downloads ?? {}) });
        setVersion(appInfo.version);
        setHome(appInfo.home);
      })
      .catch((e) => {
        if (!cancelled) setError(errorText(e));
      });
    return () => { cancelled = true; };
  }, [reloadKey]);

  // The command palette can ask for a section (transfer, privacy, updates).
  useEffect(() => {
    const go = () => {
      const intent = takeIntent("settings");
      if (intent) window.setTimeout(() => document.getElementById(`settings-${intent}`)?.scrollIntoView?.({ block: "start" }), 50);
    };
    go();
    window.addEventListener(INTENT_EVENT, go);
    return () => window.removeEventListener(INTENT_EVENT, go);
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const ports = parsePorts(portsStr);

      const model_dirs = modelDirsStr
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);

      const llamacpp_build_folders = buildFoldersStr
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);

      const extra_endpoints = extraServersStr
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);

      await api.settingsSave({
        ...(loaded || {}),
        ports,
        model_dirs,
        llamacpp_build_folders,
        extra_endpoints,
        // The theme saves itself when picked; keep whatever is current, not the loaded copy.
        theme: getTheme(),
        default_suite: defaultSuite,
        default_thinking: defaultThinking,
        share_results: shareResults,
        community_url: communityUrl,
        update_checks: updateChecks,
        notifications,
        llamacpp_router: llamaRouter,
        keep_engines_running: keepEngines,
        llamacpp_router_options: routerOpts,
        llamacpp_channel: llamaChannel,
        show_advanced: showAdvanced,
        downloads: dl,
        // The level and the guide save themselves; keep what is current, not the loaded copy.
        experience: experience.chosen ?? loaded?.experience ?? null,
        onboarded: experience.onboarded || !!loaded?.onboarded,
      } as SettingsType);
      setSaved(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        title="Settings"
        description="Where Anvil looks for engines and models, benchmark defaults, sharing and appearance."
        actions={
          <>
            {saved && <Badge tone="ok" dot>Settings saved.</Badge>}
            <Button type="submit" form="settings-form" variant="primary" icon="check" loading={saving}>
              Save
            </Button>
          </>
        }
      />

      {error && <Notice tone="error">{error}</Notice>}

      <form id="settings-form" onSubmit={(e) => { e.preventDefault(); handleSave(); }}>
        <Card style={{ padding: "4px 24px" }}>
          <SettingsSection lang={lang} id="settings-appearance" title={t("Appearance")} description={t("System follows your Windows, macOS or Linux setting. Changes apply and save right away.")}>
            <label>
              <span>{t("Language")}</span>
              <LanguageSelect />
              <span className="field-hint">{t("The first-run guide, Home, Chat, What runs on my PC, Discover, Models, Engines and the glossary are translated. Other pages are still in English.")}</span>
            </label>
            <div className="field">
              <span>{t("Theme")}</span>
              <SegmentedControl<ThemeChoice>
                label={t("Theme")}
                value={theme}
                onChange={(t) => void chooseTheme(t)}
                options={THEME_CHOICES.map((c) => ({ ...c, label: t(c.label) }))}
              />
            </div>
            <label>
              <span>{t("Text size")}</span>
              <select value={textSize} onChange={(e) => setTextSize(Number(e.target.value) as TextSize)}>
                {TEXT_SIZES.map((s) => <option key={s} value={s}>{s === 100 ? t("{percent}% (standard)", { percent: s }) : `${s}%`}</option>)}
              </select>
              <span className="field-hint">{t("Makes everything in the window larger or smaller. {key} and +, - or 0 do the same on any page.", { key: MOD })}</span>
            </label>
          </SettingsSection>

          <SettingsSection id="settings-engines" title="Engine discovery" description="Anvil probes these local ports for running engines, plus any servers you list.">
            <label>
              <span>Ports to probe <HelpTip term="port" /></span>
              <input type="text" value={portsStr} onChange={(e) => setPortsStr(e.target.value)} />
              <span className="field-hint">Commas or spaces, for example 1234, 9931, 11434</span>
            </label>
            <label>
              Extra servers
              <textarea rows={3} value={extraServersStr} placeholder="http://192.168.1.20:11434" onChange={(e) => setExtraServersStr(e.target.value)} />
              <span className="field-hint">One OpenAI-compatible base URL per line</span>
            </label>
            <label>
              llama.cpp build folders
              <textarea rows={2} value={buildFoldersStr} placeholder="~/src/llama.cpp" onChange={(e) => setBuildFoldersStr(e.target.value)} />
              <span className="field-hint">One per line: a folder with llama-server in it (or in bin or build/bin), or a folder with one build per subfolder. They show up under llama.cpp builds.</span>
            </label>
            <Toggle
              label="Run llama.cpp models in one router"
              hint="Profiles and quick launches load into one llama-server, so every tool uses one URL and picks a profile by name. Off: each starts on a server of its own. Benchmarks always get their own."
              checked={llamaRouter}
              onChange={(e) => setLlamaRouter(e.target.checked)}
            />
            {llamaRouter && (experience.level === "expert" || showAdvanced) && <RouterOptions value={routerOpts} onChange={setRouterOpts} />}
            <Toggle
              label="Keep engines running after Anvil closes"
              hint="Your tools stay connected, and a loaded model keeps its memory until you stop it. Applies to engines you start from now on; the next time you open Anvil, they are listed again."
              checked={keepEngines}
              onChange={(e) => setKeepEngines(e.target.checked)}
            />
            <label>
              llama.cpp builds
              <select value={llamaChannel} onChange={(e) => setLlamaChannel(e.target.value === "nightly" ? "nightly" : "stable")}>
                <option value="stable">Stable releases</option>
                <option value="nightly">Nightly builds</option>
              </select>
              <span className="field-hint">What Install and Update offer. Stable follows llama.cpp's checked releases (every few weeks); nightly follows every build (several a day).</span>
            </label>
          </SettingsSection>

          <SettingsSection
            id="settings-updates"
            title="Privacy and updates"
            description="Anvil has no telemetry and no account. These are the only things it checks on its own."
          >
            <Toggle
              label="Check for updates automatically"
              hint="Anvil and your engines, at start-up and every 6 hours, from their public releases. Nothing installs without your click."
              checked={updateChecks}
              onChange={(e) => setUpdateChecks(e.target.checked)}
            />
            <Toggle
              label="Notify me when long work finishes"
              hint="A system notification when a download, a benchmark or an engine install ends or fails while the Anvil window is in the background. Nothing leaves your PC."
              checked={notifications}
              onChange={(e) => setNotifications(e.target.checked)}
            />
          </SettingsSection>

          <SettingsSection id="settings-experience" title="Experience level" description="How much Anvil explains. Applies at once.">
            <div className="field">
              <span>Your experience with local models</span>
              <SegmentedControl<Experience>
                label="Experience level"
                value={experience.level}
                onChange={chooseLevel}
                options={EXPERIENCE_CHOICES.map((c) => ({ id: c.id, label: c.label }))}
              />
              <ul className="field-hint" style={{ margin: 0, paddingLeft: 18 }}>
                {EXPERIENCE_CHOICES.map((c) => <li key={c.id}><strong>{c.short}:</strong> {c.effect}</li>)}
              </ul>
            </div>
            <Toggle
              label="Show advanced options by default"
              hint="Profiles open with raw arguments, environment variables and the command preview showing. On for experts unless you turn it off."
              checked={showAdvanced}
              onChange={(e) => setShowAdvanced(e.target.checked)}
            />
          </SettingsSection>

          <SettingsSection id="settings-help" title="Help" description="The first-run guide, the glossary and keyboard shortcuts.">
            <div className="row">
              <Button icon="sparkles" onClick={() => help.openOnboarding?.()}>Run the first-run guide</Button>
              <Button icon="info" onClick={() => help.openGlossary?.()}>Open the glossary</Button>
              <Button icon="zap" onClick={() => help.openShortcuts?.()}>Keyboard shortcuts</Button>
            </div>
            <p className="small muted">Press <kbd>{MOD}</kbd> <kbd>K</kbd> anywhere to jump to a page, run an action or look up a term.</p>
          </SettingsSection>

          <SettingsSection id="settings-models" title="Models" description="Folders scanned for GGUF files, in addition to the Anvil library and each engine's own folder.">
            <label>
              Model folders
              <textarea rows={3} value={modelDirsStr} onChange={(e) => setModelDirsStr(e.target.value)} />
              <span className="field-hint">One folder per line</span>
            </label>
          </SettingsSection>

          <SettingsSection
            id="settings-downloads"
            title="Downloads"
            description="How model downloads use your connection. If your router or Wi-Fi drops after a while at full speed, use Stable or set a limit a bit below your internet speed. Applies when you save, the speed limit also to downloads already running."
          >
            <div className="row">
              <Button icon="check" onClick={() => setDl(stableDownloadSettings(dl))}>Use Stable</Button>
              <Button onClick={() => setDl({ ...DEFAULT_DOWNLOAD_SETTINGS, pause_during_bench: dl.pause_during_bench ?? true })}>Use Fast (default)</Button>
            </div>
            <div className="form-2">
              <label>
                Speed limit (MB/s)
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  value={dl.speed_limit_mbps}
                  onChange={(e) => setDl({ ...dl, speed_limit_mbps: Math.max(0, Number(e.target.value) || 0) })}
                />
                <span className="field-hint">
                  {dl.speed_limit_mbps > 0
                    ? `All downloads together, about ${Math.round(dl.speed_limit_mbps * 8)} Mbit/s.`
                    : "0 is no limit."}
                </span>
              </label>
              <label>
                Connections per file
                <select value={dl.connections} onChange={(e) => setDl({ ...dl, connections: Number(e.target.value) })}>
                  {[1, 2, 4, 8].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
                <span className="field-hint">For files over 1 GB. Fewer is gentler on home routers.</span>
              </label>
              <label>
                Files at once
                <select value={dl.max_active} onChange={(e) => setDl({ ...dl, max_active: Number(e.target.value) })}>
                  {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
            </div>
            <Toggle
              label="Retry when the connection drops"
              hint="A download that stalls for a minute or loses its connection waits and resumes where it stopped (up to 6 tries, from 5 seconds to 5 minutes apart) instead of failing."
              checked={dl.auto_retry}
              onChange={(e) => setDl({ ...dl, auto_retry: e.target.checked })}
            />
            <Toggle
              label="Pause downloads while a benchmark runs"
              hint="A download shares the disk, CPU and network with the engine and makes its numbers slower. Downloads wait in the queue during a run and start again about 10 seconds after it ends."
              checked={dl.pause_during_bench ?? true}
              onChange={(e) => setDl({ ...dl, pause_during_bench: e.target.checked })}
            />
            <HfAccount />
          </SettingsSection>

          <SettingsSection id="settings-benchmarks" title="Benchmarks" description="Preselected on the Benchmarks page. Thinking off keeps results comparable across engines.">
            <div className="form-2">
              <label>
                Default suite
                <select value={defaultSuite} onChange={(e) => setDefaultSuite(e.target.value)}>
                  <option value="quick">Quick</option>
                  <option value="standard">Standard</option>
                  <option value="deep">Deep</option>
                </select>
              </label>
              <label>
                Default thinking
                <select value={defaultThinking} onChange={(e) => setDefaultThinking(e.target.value as "off" | "on" | "default")}>
                  <option value="off">Off</option>
                  <option value="on">On</option>
                  <option value="default">Default</option>
                </select>
              </label>
            </div>
          </SettingsSection>

          <SettingsSection
            id="settings-sharing"
            title="Community results"
            description="Each share sends the model name (you can rename it first), the engine and its version, the run type and suite, the thinking state, context, slots, quant and KV cache type, the speed, quality or multi-agent numbers, any settings that did not match the profile, a hardware summary (OS, CPU, RAM, GPUs, VRAM), the result's id and time, the Anvil version, and a random install id that the server keeps only as a hash. Anvil never sends file paths, server addresses, prompts or answers. Share shows the exact payload before anything is sent, and a shared result can be withdrawn."
          >
            <AccessMode {...readMode} />
            <Toggle
              label="Share results (opt-in)"
              hint="Adds a Share button to valid results on the Benchmarks page."
              checked={shareResults}
              onChange={(e) => setShareResults(e.target.checked)}
            />
            <label>
              Community server
              <input type="text" value={communityUrl} onChange={(e) => setCommunityUrl(e.target.value)} />
            </label>
          </SettingsSection>

          <SettingsSection
            id="settings-transfer"
            title="Backup and transfer"
            description="Save your profiles and settings to one JSON or TOML file, or bring them in from another PC. Files go to the exports folder in the data folder."
          >
            <DataCheck key={reloadKey} />
            <TransferPanel onImported={() => setReloadKey((k) => k + 1)} />
          </SettingsSection>

          <SettingsSection id="settings-privacy" title="About" description="Anvil is open source under the MIT license.">
            <dl className="dl">
              <dt>Version</dt>
              <dd className="num">Anvil v{version}</dd>
              <dt>Data folder</dt>
              <dd className="mono">Files are kept in {home}</dd>
            </dl>
            <DiagnosticsPanel />
            <div className="row">
              <Button
                icon="refresh"
                onClick={() => void updates.check()}
                loading={updates.status === "checking"}
                disabled={updates.status === "installing"}
              >
                Check for updates
              </Button>
              {updates.status === "ready" && updates.update && (
                <Button
                  variant="primary"
                  icon="download"
                  onClick={() => void updates.install()}
                  disabled={updates.jobs > 0}
                >
                  Install v{updates.update.version} and restart
                </Button>
              )}
            </div>
            <p className="small muted" role="status">
              {updates.status === "checking" && "Checking for updates..."}
              {updates.status === "current" && "Anvil is up to date."}
              {updates.status === "ready" && updates.update &&
                (updates.jobs > 0
                  ? `Anvil ${updates.update.version} is ready. It installs once the ${updates.jobs} running job${updates.jobs === 1 ? " finishes" : "s finish"}.`
                  : `Anvil ${updates.update.version} is downloaded and ready to install.`)}
              {updates.status === "installing" && "Installing the update..."}
            </p>
            {updates.error && <Notice tone="error">Update: {updates.error}</Notice>}
            {updates.status !== "installing" && updates.update && newInRelease(updates.update.notes) && (
              <details className="whats-new" open>
                <summary>What's new in v{updates.update.version}</summary>
                <ReleaseNotes text={newInRelease(updates.update.notes) ?? ""} />
              </details>
            )}
            <WhatAnvilChanges />
            <p className="small muted">
              Portable mode <HelpTip term="portable" />: put an empty portable.flag file next to the Anvil program to keep everything in an AnvilData folder beside it, or set ANVIL_HOME to any folder.
            </p>
          </SettingsSection>
        </Card>
      </form>
    </div>
  );
}
