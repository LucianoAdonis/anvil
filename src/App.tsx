import { useEffect, useRef, useState } from "react";
import "./styles.css";
import { api, type AppInfo } from "./lib/api";
import { applyTheme, announceTheme, THEME_EVENT, type ThemeChoice } from "./lib/theme";
import { Button, Icon, ToastProvider, type IconName } from "./components/ui";
import StatusBar, { useShellStatus } from "./components/StatusBar";
import { UpdateButton, UpdatesProvider } from "./lib/updates";
import Home from "./pages/Home";
import Engines from "./pages/Engines";
import Models from "./pages/Models";
import Profiles from "./pages/Profiles";
import Benchmarks from "./pages/Benchmarks";
import Hardware from "./pages/Hardware";
import SettingsPage from "./pages/Settings";
import Community from "./pages/Community";
import Chat from "./pages/Chat";
import Dashboard from "./pages/Dashboard";
import Discover from "./pages/Discover";
import Integrations from "./pages/Integrations";
import Builds from "./pages/Builds";
import Optimize from "./pages/Optimize";

export type PageId = "home" | "chat" | "engines" | "models" | "profiles" | "benchmarks" | "community" | "hardware" | "settings" | "dashboard" | "discover" | "integrations" | "builds" | "optimize";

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
      { id: "home", label: "Home", icon: "home" },
      { id: "dashboard", label: "Dashboard", icon: "dashboard" },
    ],
  },
  {
    label: "Run",
    items: [
      { id: "chat", label: "Chat", icon: "chat" },
      { id: "engines", label: "Engines", icon: "engine" },
      { id: "models", label: "Models", icon: "models" },
      { id: "discover", label: "Discover", icon: "sparkles" },
      { id: "builds", label: "Your build", icon: "gauge" },
      { id: "profiles", label: "Profiles", icon: "profiles" },
    ],
  },
  {
    label: "Measure",
    items: [
      { id: "benchmarks", label: "Benchmarks", icon: "benchmarks" },
      { id: "community", label: "Community", icon: "community" },
    ],
  },
  {
    label: "System",
    items: [
      { id: "integrations", label: "Integrations", icon: "link" },
      { id: "hardware", label: "Hardware", icon: "hardware" },
      { id: "settings", label: "Settings", icon: "settings" },
      { id: "optimize", label: "Optimize", icon: "zap" },
    ],
  },
];

const THEME_NEXT: Record<ThemeChoice, ThemeChoice> = { system: "light", light: "dark", dark: "system" };
const THEME_ICON: Record<ThemeChoice, IconName> = { system: "monitor", light: "sun", dark: "moon" };
const THEME_LABEL: Record<ThemeChoice, string> = { system: "System", light: "Light", dark: "Dark" };

function renderPage(page: PageId, navigate: (p: PageId) => void) {
  switch (page) {
    case "home": return <Home onNavigate={navigate} />;
    case "dashboard": return <Dashboard onNavigate={navigate} />;
    case "chat": return <Chat />;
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
  }
}

function Shell() {
  const [page, setPage] = useState<PageId>("home");
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [theme, setTheme] = useState<ThemeChoice>("system");
  const status = useShellStatus();
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    api.appInfo().then(setInfo).catch(() => setInfo(null));
    // Apply the saved theme at start-up, not only when Settings is opened.
    api.settingsGet()
      .then((s) => {
        const t = (["light", "dark"].includes(s.theme) ? s.theme : "system") as ThemeChoice;
        setTheme(t);
        applyTheme(t);
      })
      .catch(() => {});
    const onTheme = (e: Event) => setTheme((e as CustomEvent<ThemeChoice>).detail);
    window.addEventListener(THEME_EVENT, onTheme);
    return () => window.removeEventListener(THEME_EVENT, onTheme);
  }, []);

  // Each page starts at the top.
  useEffect(() => {
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [page]);

  async function cycleTheme() {
    const next = THEME_NEXT[theme];
    setTheme(next);
    announceTheme(next);
    try {
      const s = await api.settingsGet();
      await api.settingsSave({ ...s, theme: next });
    } catch {
      // The choice still applies for this session.
    }
  }

  const runningCount = (status.engines ?? []).filter((e) => e.running).length;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-tile">
            <Icon name="anvil" size={20} />
          </span>
          <span>
            <div className="brand-name">Anvil</div>
            <div className="brand-sub">Local LLM workbench</div>
          </span>
        </div>
        <nav className="nav" aria-label="Sections">
          {NAV.map((group, gi) => (
            <div className="nav-group" key={group.label ?? gi}>
              {group.label && <div className="nav-group-label" aria-hidden="true">{group.label}</div>}
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="nav-item"
                  aria-current={page === item.id ? "page" : undefined}
                  onClick={() => setPage(item.id)}
                >
                  <Icon name={item.icon} size={17} />
                  {item.label}
                  {item.id === "engines" && runningCount > 0 && (
                    <span className="nav-count" aria-label={`${runningCount} running`}>{runningCount}</span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <UpdateButton />
          <Button
            variant="ghost"
            size="sm"
            icon={THEME_ICON[theme]}
            aria-label={`Theme: ${THEME_LABEL[theme]}. Switch theme`}
            title={`Theme: ${THEME_LABEL[theme]}`}
            onClick={() => void cycleTheme()}
          >
            {THEME_LABEL[theme]}
          </Button>
          <span className="spacer" />
          <span className="version">{info ? `v${info.version}` : ""}</span>
        </div>
      </aside>
      <div className="workspace">
        <main className="content" ref={mainRef} id="main">
          {renderPage(page, setPage)}
        </main>
        <StatusBar
          engines={status.engines}
          hardware={status.hardware}
          jobs={status.jobs}
          version={info ? `v${info.version}` : null}
          preview={!!window.__ANVIL_PREVIEW__}
          onOpenEngines={() => setPage("engines")}
        />
      </div>
    </div>
  );
}

export default function App() {
  return (
    <UpdatesProvider>
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </UpdatesProvider>
  );
}
