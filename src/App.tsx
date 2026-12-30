import { InEnglish } from "./components/help/InEnglish";
import { msg, rich, t, useLang } from "./lib/i18n";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./styles.css";
import { api, type AppInfo, type DiagnosticsInfo } from "./lib/api";
import { refreshEngines } from "./lib/engineStatus";
import { chooseTheme, getTheme, nextTheme, parseTheme, setTheme, THEME_CHOICES, useTheme, type ThemeChoice } from "./lib/theme";
import { Icon, Menu, Notice, Skeleton, ToastProvider, useToast, type IconName } from "./components/ui";
import { BrandMark } from "./components/ui";
import StatusBar, { useShellStatus } from "./components/StatusBar";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { useEngineSlice } from "./lib/engineStatus";
import { errorText } from "./lib/format";
import { TipsProvider } from "./lib/tips";
import { ExperienceProvider, useExperience } from "./lib/experience";
import { outdated, startEngineUpdateChecks, useEngineUpdates } from "./lib/engineUpdates";
import { UpdateButton, UpdatesProvider, useUpdates, VersionButton } from "./lib/updates";
import { useLongWorkNotifications } from "./lib/notify";
import { SETTINGS_INDEX } from "./lib/settingsIndex";
import { reportProblem } from "./lib/reportProblem";
import { ReportProblemButton } from "./components/help/ReportProblem";
import { WhatsNewNotice } from "./components/WhatsNew";
import Home from "./pages/Home";
import Engines from "./pages/Engines";
import ChatPage from "./pages/Chat";
// Pages other than Home, Engines and Chat load on first visit (a smaller first chunk to parse).
const Models = lazy(() => import("./pages/Models"));
const Profiles = lazy(() => import("./pages/Profiles"));
const Benchmarks = lazy(() => import("./pages/Benchmarks"));
const Hardware = lazy(() => import("./pages/Hardware"));
const SettingsPage = lazy(() => import("./pages/Settings"));
const Community = lazy(() => import("./pages/Community"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const Discover = lazy(() => import("./pages/Discover"));
const Integrations = lazy(() => import("./pages/Integrations"));
const Builds = lazy(() => import("./pages/Builds"));
const Optimize = lazy(() => import("./pages/Optimize"));
const Glossary = lazy(() => import("./pages/Glossary"));
const Tools = lazy(() => import("./pages/Tools"));
const Simulator = lazy(() => import("./pages/Simulator"));
const OtherBenchmarks = lazy(() => import("./pages/OtherBenchmarks"));
// Chat stays mounted on every page once opened: it re-renders only when its own props change.
const Chat = memo(ChatPage);
import { HelpContext, type HelpActions } from "./components/help/HelpContext";
import { CommandPalette, privatePalette, type PaletteItem } from "./components/help/CommandPalette";
import { ShortcutsSheet } from "./components/help/ShortcutsSheet";
import { GlossaryDrawer } from "./components/help/GlossaryDrawer";
import { Onboarding, type GuidePoint } from "./components/help/Onboarding";
import { ExperiencePrompt, GuideResume } from "./components/help/ExperiencePrompt";
import { glossary } from "./lib/glossary";
import { OTHER_BENCHMARKS, toolIntent } from "./lib/otherBenchmarks";
import { setIntent } from "./lib/intents";
import { NavContext } from "./lib/nav";
import { paletteModel, profileStartIntent, routerAction } from "./lib/paletteActions";
import { matchShortcut, MOD, NUMBERED_PAGES } from "./lib/shortcuts";

export type PageId = "home" | "chat" | "engines" | "models" | "profiles" | "benchmarks" | "community" | "hardware" | "settings" | "dashboard" | "discover" | "integrations" | "builds" | "optimize" | "glossary" | "tools" | "simulator" | "other-benchmarks";

interface NavItem {
  id: PageId;
  label: string;
  icon: IconName;
}

// Sidebar groups. A new page is one entry here plus one line in renderPage.
export const NAV: { label: string | null; items: NavItem[] }[] = [
  {
    label: null,
    items: [
      { id: "home", label: msg("Home"), icon: "home" },
      { id: "dashboard", label: msg("Dashboard"), icon: "dashboard" },
    ],
  },
  {
    label: msg("Run"),
    items: [
      { id: "chat", label: msg("Chat"), icon: "chat" },
      { id: "engines", label: msg("Engines"), icon: "engine" },
      { id: "models", label: msg("Models"), icon: "models" },
      { id: "discover", label: msg("Discover"), icon: "sparkles" },
      { id: "builds", label: msg("What runs on my PC"), icon: "gauge" },
      { id: "profiles", label: msg("Profiles"), icon: "profiles" },
      { id: "optimize", label: msg("Optimize"), icon: "zap" },
    ],
  },
  {
    label: msg("Measure"),
    items: [
      { id: "benchmarks", label: msg("Benchmarks"), icon: "benchmarks" },
      { id: "community", label: msg("Community"), icon: "community" },
      { id: "simulator", label: msg("Speed simulator"), icon: "compare" },
      { id: "other-benchmarks", label: msg("Other benchmarks"), icon: "external" },
    ],
  },
  {
    label: msg("System"),
    items: [
      { id: "integrations", label: msg("Integrations"), icon: "link" },
      { id: "tools", label: msg("Tools"), icon: "wrench" },
      { id: "hardware", label: msg("Hardware"), icon: "hardware" },
      { id: "glossary", label: msg("Glossary"), icon: "info" },
      { id: "settings", label: msg("Settings"), icon: "settings" },
    ],
  },
];

/** Keep the familiar page IDs and shortcuts, but group the first few tasks for newcomers. */
const NEWCOMER_GROUPS: { label: string | null; pages: PageId[] }[] = [
  { label: null, pages: ["home"] },
  { label: msg("Choose a model"), pages: ["builds", "discover", "models"] },
  { label: msg("Run and chat"), pages: ["engines", "chat", "benchmarks"] },
  { label: null, pages: ["glossary", "settings"] },
];
export const NEWCOMER_PAGES = NEWCOMER_GROUPS.flatMap((group) => group.pages);
/** Pages whose text goes through t(). The others say that they are in English. */
const TRANSLATED_PAGES = new Set<PageId>(["home", "chat", "glossary", "builds", "discover", "models", "engines"]);
const MORE_KEY = "anvil.nav.more";

export function pageLabel(id: PageId): string {
  return NAV.flatMap((g) => g.items).find((i) => i.id === id)?.label ?? id;
}

// Extra words the command palette matches for each page.
const PAGE_WORDS: Partial<Record<PageId, string>> = {
  engines: "runtime backend server llama.cpp lm studio ollama install",
  models: "library gguf files downloads storage",
  discover: "hugging face search download new models",
  profiles: "launch config arguments flags env",
  benchmarks: "speed test tokens per second",
  builds: "your build hardware what to expect tier which models run on this pc",
  integrations: "tools claude code continue cline opencode",
  tools: "mcp servers web search fetch browser playwright filesystem git memory skills agent tool calls",
  glossary: "help terms explain learn",
  settings: "preferences options privacy updates export import",
  simulator: "compare mac pc gpu expected speed estimate quant quality tok/s feel reading",
  "other-benchmarks": "external links cpu gpu ram memory bandwidth disk ssd stress stability test tools cinebench geekbench 3dmark llama-bench memtest",
};

/** Sidebar theme picker: shows the choice (System stays System) and opens a menu to change it. */
function ThemeMenu() {
  const { choice } = useTheme();
  const current = THEME_CHOICES.find((th) => th.id === choice) ?? THEME_CHOICES[0];
  return (
    <Menu
      className="theme-menu"
      label={t("Theme")}
      triggerLabel={t("Theme: {theme}", { theme: t(current.label) })}
      buttonLabel={t(current.label)}
      icon={current.icon}
      variant="ghost"
      placement="above"
      items={THEME_CHOICES.map((th) => ({
        label: t(th.label),
        icon: th.icon,
        checked: th.id === choice,
        onSelect: () => void chooseTheme(th.id),
      }))}
    />
  );
}

/** Browser preview only: `#page=engines` opens that page and `#theme=dark` paints that theme, so
 *  screenshots and design checks reach every screen without clicking. The desktop app ignores it. */
function previewStart(): { page: PageId | null; theme: ThemeChoice | null } {
  if (!window.__ANVIL_PREVIEW__) return { page: null, theme: null };
  const params = new URLSearchParams(window.location.hash.slice(1));
  const page = params.get("page");
  const theme = params.get("theme");
  const pages: string[] = NAV.flatMap((g) => g.items.map((i) => i.id));
  return {
    page: page && pages.includes(page) ? (page as PageId) : null,
    theme: theme === "light" || theme === "dark" ? theme : null,
  };
}

function renderPage(page: PageId, navigate: (p: PageId) => void) {
  switch (page) {
    case "home": return <Home onNavigate={navigate} />;
    case "dashboard": return <Dashboard onNavigate={navigate} />;
    // Chat stays mounted once opened (see Shell), so a reply keeps streaming on other pages.
    case "chat": return null;
    case "engines": return <Engines />;
    case "models": return <Models />;
    case "profiles": return <Profiles />;
    case "benchmarks": return <Benchmarks />;
    case "community": return <Community />;
    case "hardware": return <Hardware />;
    case "settings": return <SettingsPage />;
    case "discover": return <Discover />;
    case "integrations": return <Integrations />;
    case "builds": return <Builds onNavigate={navigate} />;
    case "optimize": return <Optimize />;
    case "glossary": return <Glossary />;
    case "tools": return <Tools />;
    case "simulator": return <Simulator />;
    case "other-benchmarks": return <OtherBenchmarks />;
  }
}

/** What a page shows while its code loads. */
function PageLoading() {
  return (
    <div className="stack" role="status" aria-label={t("Loading page")} style={{ padding: 16 }}>
      <Skeleton width={220} height={28} />
      <Skeleton height={120} />
    </div>
  );
}

/** The status bar, subscribed to the shared engine state itself, so a poll re-renders it and
 *  not the whole shell (with the open page and Chat). */
function ShellStatusBar({ version, onOpenEngines, onJobNext }: { version: string | null; onOpenEngines: () => void; onJobNext: (page: string, intent?: string) => void }) {
  const status = useShellStatus(onJobNext);
  return (
    <StatusBar
      engines={status.engines}
      presence={status.presence}
      starting={status.starting}
      hardware={status.hardware}
      jobs={status.jobs}
      version={version}
      preview={!!window.__ANVIL_PREVIEW__}
      onOpenEngines={onOpenEngines}
    />
  );
}

/** The running count on the Engines nav item: re-renders only when the count changes. */
function RunningCount() {
  const n = useEngineSlice((s) => (s.detected ?? []).filter((e) => e.running).length);
  return n > 0 ? <span className="nav-count" aria-label={t("{n} running", { n })}>{n}</span> : null;
}

/** How many installed engines are behind their latest release. */
function OutdatedCount() {
  const n = outdated(useEngineUpdates().checks).length;
  if (n === 0) return null;
  const text = n === 1 ? t("1 engine is outdated") : t("{n} engines are outdated", { n });
  return <span className="nav-outdated" role="img" aria-label={text} title={text}><Icon name="download" size={12} />{n}</span>;
}

/** Start-up notices: settings that could not be read, store files that were skipped or reset,
 *  and a crash in the last session. Each can be dismissed. */
function StartupNotices({ settingsError, info, onDismissSettings }: { settingsError: string | null; info: DiagnosticsInfo | null; onDismissSettings: () => void }) {
  const [dismissed, setDismissed] = useState<string[]>([]);
  const hide = (id: string) => setDismissed((d) => [...d, id]);
  const problems = (info?.problems ?? []).filter((p) => !dismissed.includes(`p:${p.file}`));
  const crash = info?.recent_crashes[0] ?? null;
  const reveal = (path: string) => void api.revealPath(path).catch(() => { /* ignore: the path is shown */ });
  if (!settingsError && problems.length === 0 && (!crash || dismissed.includes("crash"))) return null;
  return (
    <div className="stack" style={{ gap: 8, marginBottom: 12 }}>
      {settingsError && (
        <Notice tone="error">
          {t("Settings could not be loaded: {settingsError}", { settingsError })}{" "}
          <button type="button" className="link-button" onClick={onDismissSettings}>{t("Dismiss")}</button>
        </Notice>
      )}
      {problems.map((p) => (
        <Notice key={p.file} tone="warn">
          {p.area === "settings" || p.area === "downloads"
            ? <>{t("{file} could not be read and was reset ({error}).", { file: fileName(p.file), error: p.error })}{p.moved_to ? <>{" "}{rich("The old file is at {path}.", { path: <code>{p.moved_to}</code> })}</> : null}</>
            : <>{t("{file} could not be read and is not listed: {error}", { file: fileName(p.file), error: p.error })}</>}{" "}
          <button type="button" className="link-button" onClick={() => reveal(p.moved_to ?? p.file)}>{t("Show file")}</button>{" "}
          <button type="button" className="link-button" onClick={() => hide(`p:${p.file}`)}>{t("Dismiss")}</button>
        </Notice>
      ))}
      {crash && !dismissed.includes("crash") && (
        <Notice tone="warn">
          {t("Anvil closed unexpectedly last time. A crash note was saved; attaching it to an issue helps fix it.")}{" "}
          <button type="button" className="link-button" onClick={() => reveal(crash)}>{t("Show crash note")}</button>{" "}
          <ReportProblemButton size="sm" variant="ghost" what={t("Anvil closed unexpectedly. What I was doing:")} />{" "}
          <button type="button" className="link-button" onClick={() => hide("crash")}>{t("Dismiss")}</button>
        </Notice>
      )}
    </div>
  );
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function Shell() {
  const lang = useLang();
  useLongWorkNotifications();
  const updates = useUpdates();
  useEffect(() => (import.meta.env.DEV ? undefined : startEngineUpdateChecks()), []);
  const [page, setPage] = useState<PageId>(() => previewStart().page ?? "home");
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [diag, setDiag] = useState<DiagnosticsInfo | null>(null);
  const goToRef = useRef<(p: PageId, intent?: string) => void>(() => {});
  const notify = useToast();
  const { level } = useExperience();
  const simpleNav = level === "new";
  const [moreOpen, setMoreOpen] = useState(() => {
    try {
      return window.localStorage.getItem(MORE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleMore = () => setMoreOpen((o) => {
    try {
      window.localStorage.setItem(MORE_KEY, o ? "0" : "1");
    } catch {
      // Storage can be off; the group just starts collapsed.
    }
    return !o;
  });
  // A page change from the keyboard or the palette moves focus to the new page's heading, so a
  // screen reader says where it landed; a click on the nav keeps focus on the nav.
  const focusHeading = useRef(false);
  const openPage = (p: PageId) => {
    focusHeading.current = true;
    setPage(p);
  };
  const mainRef = useRef<HTMLElement>(null);
  const [palette, setPalette] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [onboarding, setOnboarding] = useState(false);
  // Where a paused guide picks up (a guide button opened a page), and where the open one started.
  const [guidePaused, setGuidePaused] = useState<GuidePoint | null>(null);
  const [guideStart, setGuideStart] = useState<GuidePoint | null>(null);
  const openGuide = useCallback((at: GuidePoint | null = null) => {
    setGuideStart(at);
    setGuidePaused(null);
    setOnboarding(true);
  }, []);
  const [glossaryId, setGlossaryId] = useState<string | null>(null);
  // Chat is mounted the first time it is opened and then kept (hidden on other pages), so the
  // open chat, the draft and a reply being written survive moving around the app.
  const [chatMounted, setChatMounted] = useState(false);
  useEffect(() => {
    if (page === "chat") setChatMounted(true);
  }, [page]);

  useEffect(() => {
    api.appInfo().then(setInfo).catch(() => setInfo(null));
    // Apply the saved theme at start-up, not only when Settings is opened.
    api.settingsGet()
      .then((s) => {
        // Settings are the source of truth; the cached choice painted the first frame.
        setTheme(previewStart().theme ?? parseTheme(s.theme));
        // First run: the guide opens once. In browser preview only on request (#onboarding).
        const preview = !!window.__ANVIL_PREVIEW__;
        if (preview ? window.location.hash.includes("onboarding") : !s.onboarded) openGuide();
      })
      .catch((e) => setSettingsError(errorText(e)))
      // A settings file that was reset, skipped profiles or results, a crash last time. Asked
      // after settings, which is what finds a broken settings.json.
      .finally(() => {
        Promise.resolve()
          .then(() => api.diagnosticsInfo())
          .then((d) => { if (d) setDiag(d); })
          .catch(() => { /* ignore: an older backend has no diagnostics_info */ });
      });
  }, [openGuide]);

  // Each page starts at the top, with its name in the window title.
  useEffect(() => {
    mainRef.current?.scrollTo?.({ top: 0 });
    document.title = `${t(pageLabel(page))} · Anvil`;
    if (!focusHeading.current) return;
    focusHeading.current = false;
    const timer = window.setTimeout(() => {
      const h = Array.from(mainRef.current?.querySelectorAll<HTMLElement>("h1") ?? []).find((el) => !el.closest("[hidden]"));
      h?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [page, lang]);

  // Stable context values, so their consumers do not re-render with every shell render.
  const help: HelpActions = useMemo(() => ({
    openGlossary: (id?: string) => {
      if (id) setGlossaryId(id);
      else setPage("glossary");
    },
    openPalette: () => setPalette(true),
    openShortcuts: () => setShortcuts(true),
    openOnboarding: () => openGuide(),
  }), [openGuide]);

  const goTo = useCallback((p: PageId, intent?: string) => {
    if (intent) setIntent(p, intent);
    setPage(p);
  }, []);
  goToRef.current = goTo;
  const nav = useCallback((p: string, intent?: string) => goTo(p as PageId, intent), [goTo]);
  const openEngines = useCallback(() => setPage("engines"), []);
  const jobNext = useCallback((p: string, intent?: string) => goToRef.current(p as PageId, intent), []);

  // Global shortcuts (src/lib/shortcuts.ts). Only Ctrl+K works while one of our dialogs is open.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const action = matchShortcut(e);
      if (!action) return;
      if (action.type === "palette") {
        e.preventDefault();
        setPalette((o) => !o);
        return;
      }
      if (document.querySelector(".overlay, .drawer-layer")) return;
      e.preventDefault();
      if (action.type === "shortcuts") setShortcuts(true);
      else if (action.type === "glossary") openPage("glossary");
      else if (action.type === "theme") void chooseTheme(nextTheme(getTheme()));
      else if (action.type === "page") openPage(action.page as PageId);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Profiles, runs and router models as palette entries: Start, Edit, Stop, Load and Unload.
  // Read each time the palette opens, so the list matches what is saved and running now.
  const [hideLocal, setHideLocal] = useState(privatePalette);
  const [paletteLive, setPaletteLive] = useState<PaletteItem[]>([]);
  useEffect(() => {
    setPaletteLive([]);
    if (!palette || hideLocal) return;
    let live = true;
    const done = (title: string, text?: string) => {
      notify({ title, text, tone: "ok" });
      void refreshEngines({ force: true });
    };
    const failed = (title: string) => (e: unknown) => notify({ title, text: errorText(e), tone: "bad" });
    Promise.allSettled([api.profilesList(), api.engineRuns(), api.routerStatus(), api.enginesStarted()]).then(([profiles, runs, router, started]) => {
      if (!live) return;
      const items: PaletteItem[] = [];
      for (const p of profiles.status === "fulfilled" ? profiles.value ?? [] : []) {
        items.push(
          { confirm: t("Start the saved profile and load its model?"), id: `profile-start-${p.name}`, label: t("Start {name}", { name: p.name }), group: "Profiles", icon: "play", keywords: `profile run launch ${paletteModel(p.model)} ${p.engine}`, run: () => goTo("profiles", profileStartIntent(p)) },
          { id: `profile-edit-${p.name}`, label: t("Edit {name}", { name: p.name }), group: "Profiles", icon: "pencil", keywords: `profile open change ${paletteModel(p.model)} ${p.engine}`, run: () => goTo("profiles", `select:${p.name}`) },
        );
      }
      for (const r of runs.status === "fulfilled" ? runs.value ?? [] : []) {
        if (r.state !== "running" && r.state !== "starting") continue;
        const peers = started.status === "fulfilled" ? started.value?.filter(s => s.profile === r.key && s.engine === r.engine && s.base_url === r.base_url && s.pid === r.pid) : [];
        const launch = peers?.length === 1 && r.pid && r.pid > 0 ? peers[0].launch_id : null;
        if (!launch) {
          items.push({ id: `run-review-${r.key}`, label: t("Review {key} in Engines", { key: r.key }), group: "Profiles", icon: "engine", keywords: "stop running", run: () => openPage("engines") });
          continue;
        }
        items.push({ confirm: t("Stop this running server? Active requests may be interrupted."), id: `run-stop-${r.key}`, label: t("Stop {key}", { key: r.key }), group: "Profiles", icon: "stop", keywords: `stop end kill running ${r.engine} ${r.loaded_models.map(paletteModel).join(" ")}`, run: () => void api.engineStopConfirmed(r.key, launch).then((o) => done(o?.message ?? t("Stopped {key}", { key: r.key }))).catch(failed(t("Could not stop {key}", { key: r.key }))) });
      }
      const rs = router.status === "fulfilled" ? router.value : null;
      if (rs?.running) {
        for (const m of rs.models) {
          if (!["loaded", "unloaded", "sleeping"].includes(m.state)) continue;
          const action = runs.status === "fulfilled" && profiles.status === "fulfilled"
            ? routerAction(rs, m, runs.value, profiles.value) : null;
          const name = paletteModel(m.id);
          const unload = m.state === "loaded";
          const verb = unload ? "unload" : "load";
          if (!action) {
            items.push({ id: `router-review-${m.id}`, label: t("Review {name} in Engines", { name }), group: "Profiles",
              icon: "engine", keywords: "llama.cpp router model load unload", run: () => openPage("engines") });
            continue;
          }
          items.push({
            confirm: unload ? t("Unload this model? Active requests may be interrupted.") : t("Load this model into memory?"),
            id: `router-${verb}-${m.id}`, label: unload ? t("Router · unload {name}", { name }) : t("Router · load {name}", { name }), group: "Profiles",
            icon: unload ? "stop" : "play", keywords: "llama.cpp router model free memory",
            run: () => void action().then(done).catch(failed(unload ? t("Could not unload {name}", { name }) : t("Could not load {name}", { name }))),
          });
        }
      }
      setPaletteLive(items);
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palette, hideLocal]);

  const paletteItems: PaletteItem[] = [
    ...NAV.flatMap((g) => g.items).map((item) => {
      const n = NUMBERED_PAGES.indexOf(item.id as (typeof NUMBERED_PAGES)[number]);
      return {
        id: `page-${item.id}`,
        label: t(item.label),
        group: "Pages" as const,
        icon: item.icon,
        keywords: `go to open ${item.id} ${item.label} ${PAGE_WORDS[item.id] ?? ""}`,
        keys: n >= 0 ? [MOD, String(n + 1)] : item.id === "settings" ? [MOD, ","] : undefined,
        run: () => openPage(item.id),
      };
    }),
    { id: "act-new-profile", label: t("New profile"), group: "Actions", icon: "plus", keywords: "create profile launch config engine", run: () => goTo("profiles", "new") },
    { id: "act-guide", label: t("Run the first-run guide"), group: "Actions", icon: "sparkles", keywords: "onboarding welcome wizard setup help start", run: () => openGuide() },
    { id: "act-level", label: t("Experience level"), group: "Actions", icon: "sparkles", keywords: "beginner newcomer expert explain less tips help level", run: () => goTo("settings", "experience") },
    { id: "act-shortcuts", label: t("Keyboard shortcuts"), group: "Actions", icon: "info", keys: ["?"], keywords: "keys cheat sheet hotkeys", run: () => setShortcuts(true) },
    ...THEME_CHOICES.map((th) => ({
      id: `act-theme-${th.id}`,
      label: th.id === "system" ? t("Theme: follow the system") : t("Theme: {theme}", { theme: t(th.label).toLowerCase() }),
      group: "Actions" as const,
      icon: th.icon,
      keywords: "theme dark light system appearance mode colour color",
      run: () => void chooseTheme(th.id),
    })),
    { id: "act-export", label: t("Export or import profiles and settings"), group: "Actions", icon: "share", keywords: "backup transfer json toml", run: () => goTo("settings", "transfer") },
    { id: "act-privacy", label: t("What Anvil changes on your PC"), group: "Actions", icon: "folder", keywords: "privacy telemetry network files uninstall disk", run: () => goTo("settings", "privacy") },
    { id: "act-diagnostics", label: t("Open logs folder or create a diagnostics file"), group: "Actions", icon: "folder", keywords: "logs crash debug support diagnostics", run: () => goTo("settings", "diagnostics") },
    { id: "act-report", label: t("Report a problem"), group: "Actions", icon: "share", keywords: "bug issue crash broken feedback github support", run: () => void reportProblem().catch(() => {}) },
    { id: "act-updates", label: t("Check for Anvil updates"), group: "Actions", icon: "refresh", keywords: "version upgrade update new release what's new notes", run: () => updates.openDialog() },
    { id: "act-bench", label: t("Run a benchmark"), group: "Actions", icon: "benchmarks", keywords: "speed test tokens per second", run: () => openPage("benchmarks") },
    ...SETTINGS_INDEX.map((s) => ({
      id: `setting-${s.id}`,
      label: t("Settings: {section}", { section: t(s.label) }),
      group: "Settings" as const,
      icon: "settings" as const,
      keywords: s.keywords,
      run: () => goTo("settings", s.id),
    })),
    ...paletteLive,
    ...OTHER_BENCHMARKS.flatMap((g) => g.tools.map((t) => ({
      id: `other-bench-${t.id}`,
      label: t.name,
      group: "Other benchmarks" as const,
      icon: "external" as const,
      keywords: `${g.title} ${t.maker} ${t.keywords}`,
      run: () => goTo("other-benchmarks", toolIntent(t.id)),
    }))),
    ...glossary().map((e) => ({
      id: `term-${e.id}`,
      label: e.term,
      group: "Glossary" as const,
      icon: "info" as const,
      hint: e.short,
      keywords: (e.aka ?? []).join(" "),
      run: () => setGlossaryId(e.id),
    })),
  ];

  const navButton = (item: NavItem) => (
    <button
      key={item.id}
      type="button"
      className="nav-item"
      title={t(item.label)}
      aria-current={page === item.id ? "page" : undefined}
      onClick={() => setPage(item.id)}
    >
      <Icon name={item.icon} size={17} />
      <span className="nav-label">{t(item.label)}</span>
      {item.id === "engines" && <><OutdatedCount /><RunningCount /></>}
    </button>
  );

  return (
    <HelpContext.Provider value={help}>
    <NavContext.Provider value={nav}>
    <div className="shell">
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        {t("Skip to content")}
      </a>
      <aside className="sidebar">
        <div className="brand">
          <BrandMark size={28} />
          <span className="brand-text">
            <div className="brand-name">{"Anvil"}</div>
            <div className="brand-sub">{t("Local LLM workbench")}</div>
          </span>
        </div>
        <button type="button" className="nav-search" onClick={() => setPalette(true)} aria-keyshortcuts="Control+K" aria-label={t("Search and jump")} title={t("Search and jump (Ctrl+K)")}>
          <Icon name="search" size={15} />
          <span className="nav-label">{t("Search and jump")}</span>
          <span className="kbd-row" aria-hidden="true"><kbd>{MOD}</kbd><kbd>K</kbd></span>
        </button>
        <nav className="nav" aria-label={t("Sections")}>
          {(simpleNav
            ? NEWCOMER_GROUPS.map(({ label, pages }) => ({ label, items: pages.map((id) => NAV.flatMap((g) => g.items).find((i) => i.id === id)!) }))
            : NAV
          ).map((group, gi) => (
            <div className="nav-group" key={group.label ?? gi}>
              {group.label && <div className="nav-group-label" aria-hidden="true">{t(group.label)}</div>}
              {group.items.map((item) => navButton(item))}
            </div>
          ))}
          {simpleNav && (() => {
            const rest = NAV.flatMap((g) => g.items).filter((i) => !NEWCOMER_PAGES.includes(i.id));
            const open = moreOpen || rest.some((i) => i.id === page);
            return (
              <div className="nav-group nav-more">
                <button type="button" className="nav-item nav-more-toggle" aria-expanded={open} aria-controls="nav-more-list" title={t("More pages")} onClick={toggleMore}>
                  <Icon name={open ? "chevronDown" : "chevronRight"} size={17} />
                  <span className="nav-label">{t("More")}</span>
                </button>
                {open && <div id="nav-more-list">{rest.map((item) => navButton(item))}</div>}
              </div>
            );
          })()}
        </nav>
        <div className="sidebar-foot">
          <UpdateButton />
          <ThemeMenu />
          <span className="spacer" />
          <VersionButton className="version" version={info?.version ?? null} />
        </div>
      </aside>
      <div className="workspace">
        <main className="content" ref={mainRef} id="main" tabIndex={-1}>
          {guidePaused && !onboarding ? (
            <GuideResume onResume={() => openGuide(guidePaused)} onEnd={() => setGuidePaused(null)} />
          ) : !onboarding && <ExperiencePrompt />}
          <StartupNotices settingsError={settingsError} info={diag} onDismissSettings={() => setSettingsError(null)} />
          <WhatsNewNotice version={info?.version ?? null} />
          {/* One boundary per page (keyed, so another page starts clean) and one for Chat: an
              error in one leaves the sidebar, the status bar and the others working. */}
          <ErrorBoundary key={page} area={t("the {page} page", { page: t(pageLabel(page)) })}>
            {TRANSLATED_PAGES.has(page) || lang === "en" ? (
              <Suspense fallback={<PageLoading />}>{renderPage(page, setPage)}</Suspense>
            ) : (
              <>
                <p className="page-language small muted">{t("This page is still in English.")}</p>
                <InEnglish><Suspense fallback={<PageLoading />}>{renderPage(page, setPage)}</Suspense></InEnglish>
              </>
            )}
          </ErrorBoundary>
          {(chatMounted || page === "chat") && (
            <ErrorBoundary area={t("Chat")}>
              <Chat onNavigate={setPage} active={page === "chat"} />
            </ErrorBoundary>
          )}
        </main>
        <ShellStatusBar version={info ? `v${info.version}` : null} onOpenEngines={openEngines} onJobNext={jobNext} />
      </div>
      {palette && <CommandPalette items={paletteItems} hideLocal={hideLocal} setHideLocal={setHideLocal} onClose={() => setPalette(false)} />}
      {shortcuts && <ShortcutsSheet onClose={() => setShortcuts(false)} />}
      {onboarding && (
        <Onboarding
          startAt={guideStart ?? undefined}
          onClose={() => setOnboarding(false)}
          onNavigate={(p, resume, intent) => {
            goTo(p as PageId, intent);
            setGuidePaused(resume ?? null);
          }}
        />
      )}
      {glossaryId && (
        <GlossaryDrawer
          key={glossaryId}
          id={glossaryId}
          onClose={() => setGlossaryId(null)}
          onOpenPage={(id) => {
            setGlossaryId(null);
            goTo("glossary", `term:${id}`);
          }}
        />
      )}
    </div>
    </NavContext.Provider>
    </HelpContext.Provider>
  );
}

export default function App() {
  return (
    <UpdatesProvider>
      <ToastProvider>
        <TipsProvider>
          <ExperienceProvider>
            <Shell />
          </ExperienceProvider>
        </TipsProvider>
      </ToastProvider>
    </UpdatesProvider>
  );
}
