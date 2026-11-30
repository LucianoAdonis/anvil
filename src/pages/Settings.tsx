import { useEffect, useState } from "react";
import type { Settings as SettingsType } from "../lib/api";
import { api } from "../lib/api";
import { errorText } from "../lib/format";
import { useUpdates } from "../lib/updates";

export default function SettingsPage() {
  const [loaded, setLoaded] = useState<SettingsType | null>(null);
  const [portsStr, setPortsStr] = useState("");
  const [modelDirsStr, setModelDirsStr] = useState("");
  const [extraServersStr, setExtraServersStr] = useState("");
  const [theme, setTheme] = useState("system");
  const [defaultSuite, setDefaultSuite] = useState("quick");
  const [defaultThinking, setDefaultThinking] = useState<"off" | "on" | "default">("off");
  const [shareResults, setShareResults] = useState(false);
  const [communityUrl, setCommunityUrl] = useState("");
  const [version, setVersion] = useState("");
  const [home, setHome] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const updates = useUpdates();

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.settingsGet(), api.appInfo()])
      .then(([settings, appInfo]) => {
        if (cancelled) return;
        setLoaded(settings);
        setPortsStr(settings.ports.map(String).join(", "));
        setModelDirsStr(settings.model_dirs.join("\n"));
        setExtraServersStr(settings.extra_endpoints.join("\n"));
        setTheme(settings.theme);
        setDefaultSuite(settings.default_suite || "quick");
        setDefaultThinking(settings.default_thinking || "off");
        setShareResults(!!settings.share_results);
        setCommunityUrl(settings.community_url || "");
        setVersion(appInfo.version);
        setHome(appInfo.home);
      })
      .catch((e) => {
        if (!cancelled) setError(errorText(e));
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") {
      delete root.dataset.theme;
    } else {
      root.dataset.theme = theme;
    }
  }, [theme]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const ports = portsStr
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map(Number)
        .filter((n) => Number.isFinite(n));

      const model_dirs = modelDirsStr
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
        extra_endpoints,
        theme,
        default_suite: defaultSuite,
        default_thinking: defaultThinking,
        share_results: shareResults,
        community_url: communityUrl,
      });
      setSaved(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <h1>Settings</h1>
      <form className="form" onSubmit={(e) => { e.preventDefault(); handleSave(); }}>
        <label>
          Ports to probe
          <input
            type="text"
            value={portsStr}
            onChange={(e) => setPortsStr(e.target.value)}
          />
        </label>

        <label>
          Model folders
          <textarea
            rows={4}
            value={modelDirsStr}
            onChange={(e) => setModelDirsStr(e.target.value)}
          />
        </label>

        <label>
          Extra servers
          <textarea
            rows={4}
            value={extraServersStr}
            onChange={(e) => setExtraServersStr(e.target.value)}
          />
        </label>

        <label>
          Theme
          <select value={theme} onChange={(e) => setTheme(e.target.value)}>
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>

        <div className="row" style={{ alignSelf: "end" }}>
          <button type="submit" disabled={saving} className="primary">
            Save
          </button>
        </div>
      </form>

      {saved && <p>Settings saved.</p>}
      {error && (
        <div className="notice error">{error}</div>
      )}

      <h2>Defaults</h2>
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

      <h2>Community results</h2>
      <label>
        Share results (opt-in)
        <input
          type="checkbox"
          checked={shareResults}
          onChange={(e) => setShareResults(e.target.checked)}
        />
      </label>

      <label>
        Community server
        <input
          type="text"
          value={communityUrl}
          onChange={(e) => setCommunityUrl(e.target.value)}
        />
      </label>

      <p className="muted">
        Sharing sends the model name, engine, suite, thinking state, the speed numbers and a hardware summary (CPU, GPU, RAM). Anvil never sends file paths, addresses, prompts or your install id in readable form.
      </p>

      <div className="card" style={{ marginTop: "20px" }}>
        <h3>About</h3>
        <p>Anvil v{version}</p>
        <p>Files are kept in {home}</p>
        <p className="muted">Logs and crash notes: {home ? `${home}/logs` : ""}</p>
        <div className="row">
          <button
            type="button"
            onClick={() => void updates.check()}
            disabled={updates.status === "checking" || updates.status === "installing"}
          >
            Check for updates
          </button>
          {updates.status === "ready" && updates.update && (
            <button
              type="button"
              className="primary"
              onClick={() => void updates.install()}
              disabled={updates.jobs > 0}
            >
              Install v{updates.update.version} and restart
            </button>
          )}
        </div>
        <p className="muted" role="status">
          {updates.status === "checking" && "Checking for updates..."}
          {updates.status === "current" && "Anvil is up to date."}
          {updates.status === "ready" && updates.update &&
            (updates.jobs > 0
              ? `Anvil ${updates.update.version} is ready. It installs once the ${updates.jobs} running job${updates.jobs === 1 ? " finishes" : "s finish"}.`
              : `Anvil ${updates.update.version} is downloaded and ready to install.`)}
          {updates.status === "installing" && "Installing the update..."}
        </p>
        {updates.error && <div className="notice error">Update: {updates.error}</div>}
      </div>
    </div>
  );
}
