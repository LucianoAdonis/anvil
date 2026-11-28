import { useEffect, useState } from "react";
import { api, type EngineStatus, type EngineInstall as InstallResult, ENGINE_NAMES } from "../lib/api";
import { errorText } from "../lib/format";

export default function Engines() {
  const [detecting, setDetecting] = useState(false);
  const [running, setRunning] = useState<EngineStatus[]>([]);
  const [installed, setInstalled] = useState<InstallResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState("");
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  // Initial load on mount.
  useEffect(() => {
    void refresh();
  }, []);

  // Subscribe once to job events for install progress/done notifications.
  useEffect(() => {
    let unlistenProgress: (() => void) | undefined;
    let unlistenDone: (() => void) | undefined;

    async function subscribe() {
      try {
        unlistenProgress = await api.onJobProgress((e) => {
          const dataStr = typeof e.data === "string" ? e.data : JSON.stringify(e.data);
          setLog((prev) => (prev ? `${prev}\n${dataStr}` : dataStr));
        });

        unlistenDone = await api.onJobDone(async (e) => {
          if (e.ok) {
            setDoneMsg("Installation complete.");
            // Reload the installed list after a successful install.
            const [detected, installedList] = await Promise.all([api.enginesDetect(), api.enginesInstalled()]);
            setRunning(detected);
            setInstalled(installedList);
          } else {
            setDoneMsg(e.message);
          }
        });
      } catch (e) {
        // ignore subscription errors
      }
    }

    subscribe();

    return () => {
      if (unlistenProgress) unlistenProgress();
      if (unlistenDone) unlistenDone();
    };
  }, []);

  async function refresh() {
    setDetecting(true);
    setError(null);
    try {
      const [detected, installedList] = await Promise.all([api.enginesDetect(), api.enginesInstalled()]);
      setRunning(detected);
      setInstalled(installedList);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDetecting(false);
    }
  }

  return (
    <div>
      <h1>Engines</h1>

      <section className="toolbar">
        <button onClick={refresh} disabled={detecting}>
          Refresh
        </button>
      </section>

      {error && <div className="notice error">{error}</div>}

      <section>
        <h2>Running now</h2>
        {running.length === 0 ? (
          <p>No engine is answering on the probed ports.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Engine</th>
                <th>Address</th>
                <th>Version</th>
                <th>Models</th>
              </tr>
            </thead>
            <tbody>
              {running.map((eng) => (
                <tr key={eng.kind}>
                  <td>{ENGINE_NAMES[eng.kind]}</td>
                  <td className="mono">{eng.base_url}</td>
                  <td className="mono">{eng.version ?? "—"}</td>
                  <td>
                    {eng.models.filter((m) => !m.embedding).map((model, idx) => (
                      <div key={idx}>
                        {model.loaded ? (
                          <>
                            <span className="pill ok">loaded</span>{" "}
                            <span className="mono">{model.id}</span>
                            {" ("}
                            <span className="num mono">{model.context_length ?? "—"}</span>
                            {")"}
                          </>
                        ) : (
                          <>
                            <span className="mono">{model.id}</span>
                          </>
                        )}
                      </div>
                    ))}
                    {eng.note && <p className="muted" style={{ margin: "4px 0 0", fontSize: "12px" }}>{eng.note}</p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Installed</h2>
        <table>
          <thead>
            <tr>
              <th>Engine</th>
              <th>Status</th>
              <th>How to install</th>
            </tr>
          </thead>
          <tbody>
            {installed.map((item) => (
              <tr key={item.installation.kind}>
                <td>{ENGINE_NAMES[item.installation.kind]}</td>
                <td>
                  {item.installation.installed ? (
                    <>
                      <span className="pill ok">installed</span>{" "}
                      <code className="mono">{item.installation.path}</code>
                    </>
                  ) : (
                    <span className="pill warn">not installed</span>
                  )}
                </td>
                <td>
                  <p>{item.plan.summary}</p>
                  <a href={item.plan.official_url}>{item.plan.official_url}</a>
                  {item.plan.command && (
                    <>
                      {" "}
                      <code className="mono">{item.plan.command.join(" ")}</code>
                    </>
                  )}
                  {!item.installation.installed && (item.plan.managed || item.plan.command) && (
                    <button onClick={() => { setDoneMsg(null); api.engineInstall(item.installation.kind).catch((err) => setError(errorText(err))); }}>
                      Install {ENGINE_NAMES[item.installation.kind]}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {log && <div className="log">{log}</div>}
      {doneMsg && <div className="notice">{doneMsg}</div>}
    </div>
  );
}
