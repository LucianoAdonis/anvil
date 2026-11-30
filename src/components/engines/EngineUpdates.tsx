import { useEffect, useState } from "react";
import { api, type UpdateCheck, type UpdateState } from "../../lib/api";
import { errorText } from "../../lib/format";

const LABEL: Record<UpdateState, [string, string]> = {
  up_to_date: ["pill ok", "Up to date"],
  update_available: ["pill warn", "Update available"],
  newer: ["pill", "Newer than the latest release"],
  not_installed: ["pill", "Not installed"],
  unknown: ["pill", "Unknown"],
};

// Installed versus latest version of each engine. Checked once when shown and on request
// (GitHub allows 60 unauthenticated requests an hour, so this never polls).
export default function EngineUpdates({ onUpdate }: { onUpdate?: (kind: UpdateCheck["kind"]) => void }) {
  const [checks, setChecks] = useState<UpdateCheck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    setError(null);
    try {
      setChecks(await api.engineUpdates());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    void check();
  }, []);

  return (
    <section className="engine-updates">
      <h2>Engine versions</h2>
      <div className="toolbar">
        <button onClick={() => void check()} disabled={checking}>
          {checking ? "Checking..." : "Check for updates"}
        </button>
      </div>
      {error && <div className="notice error">{error}</div>}
      {checks && (
        <table>
          <thead>
            <tr>
              <th>Engine</th>
              <th>Installed</th>
              <th>Latest</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {checks.map((c) => {
              const [cls, text] = LABEL[c.state];
              return (
                <tr key={c.kind}>
                  <td>{c.name}</td>
                  <td className="mono">{c.installed ?? "none"}</td>
                  <td className="mono" title={c.source}>
                    {c.latest ?? "unknown"}
                  </td>
                  <td>
                    <span className={cls}>{text}</span>
                    {c.latest === null && <span className="muted"> {c.source}</span>}
                  </td>
                  <td>
                    {c.state === "update_available" && c.kind === "llamacpp" && onUpdate ? (
                      <button onClick={() => onUpdate(c.kind)}>Install {c.latest}</button>
                    ) : (
                      (c.state === "update_available" || c.state === "unknown") && (
                        <a href={c.release_url} target="_blank" rel="noreferrer">
                          Release page
                        </a>
                      )
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
