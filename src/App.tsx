import { useEffect, useState } from "react";
import "./styles.css";
import { api, type AppInfo } from "./lib/api";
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
import { UpdateButton, UpdatesProvider } from "./lib/updates";
import Discover from "./pages/Discover";
import Integrations from "./pages/Integrations";

export type PageId = "home" | "chat" | "engines" | "models" | "profiles" | "benchmarks" | "community" | "hardware" | "settings" | "dashboard" | "discover" | "integrations";

const PAGES: { id: PageId; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "dashboard", label: "Dashboard" },
  { id: "chat", label: "Chat" },
  { id: "engines", label: "Engines" },
  { id: "models", label: "Models" },
  { id: "profiles", label: "Profiles" },
  { id: "benchmarks", label: "Benchmarks" },
  { id: "community", label: "Community" },
  { id: "hardware", label: "Hardware" },
  { id: "settings", label: "Settings" },
  { id: "discover", label: "Discover" },
  { id: "integrations", label: "Integrations" },
];

function Mark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 9h13l3-3h2v5h-3l-2 2v2h2v3H5v-3h2v-2L3 11z" fill="currentColor" />
    </svg>
  );
}

export default function App() {
  const [page, setPage] = useState<PageId>("home");
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    api.appInfo().then(setInfo).catch(() => setInfo(null));
  }, []);

  return (
    <UpdatesProvider>
      <div className="app">
        <nav className="sidebar" aria-label="Sections">
          <div className="brand">
            <Mark /> Anvil
          </div>
          {PAGES.map((p) => (
            <button
              key={p.id}
              className="nav-item"
              aria-current={page === p.id ? "page" : undefined}
              onClick={() => setPage(p.id)}
            >
              {p.label}
            </button>
          ))}
          <div className="sidebar-foot">
            <UpdateButton />
            {info ? `v${info.version}` : ""}
          </div>
        </nav>
        <main>
          {page === "home" && <Home onNavigate={setPage} />}
          {page === "dashboard" && <Dashboard onNavigate={setPage} />}
          {page === "chat" && <Chat />}
          {page === "engines" && <Engines />}
          {page === "models" && <Models />}
          {page === "profiles" && <Profiles />}
          {page === "benchmarks" && <Benchmarks />}
          {page === "community" && <Community />}
          {page === "hardware" && <Hardware />}
          {page === "settings" && <SettingsPage />}
          {page === "discover" && <Discover />}
          {page === "integrations" && <Integrations />}
        </main>
      </div>
    </UpdatesProvider>
  );
}
