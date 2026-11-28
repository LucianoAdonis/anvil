import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { errorText } from "../lib/format";

export default function SettingsPage() {
  const [portsStr, setPortsStr] = useState("");
  const [modelDirsStr, setModelDirsStr] = useState("");
  const [extraServersStr, setExtraServersStr] = useState("");
  const [theme, setTheme] = useState("system");
  const [version, setVersion] = useState("");
  const [home, setHome] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.settingsGet(), api.appInfo()])
      .then(([settings, appInfo]) => {
        if (cancelled) return;
        setPortsStr(settings.ports.map(String).join(", "));
        setModelDirsStr(settings.model_dirs.join("\n"));
        setExtraServersStr(settings.extra_endpoints.join("\n"));
        setTheme(settings.theme);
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
        ports,
        model_dirs,
        extra_endpoints,
        theme,
        default_suite: "quick",
        default_thinking: "off",
        share_results: false,
        community_url: "https://anvil-results.convex.site",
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

      <div className="card" style={{ marginTop: "20px" }}>
        <h3>About</h3>
        <p>Anvil v{version}</p>
        <p>Files are kept in {home}</p>
      </div>
    </div>
  );
}
