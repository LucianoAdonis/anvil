import { useEffect, useState } from "react";
import { api, type LlamaCppBuild } from "../../lib/api";
import { errorText } from "../../lib/format";

// llama.cpp builds side by side: switch the one Anvil launches with one click (rollback),
// remove old Anvil-installed builds. External builds are listed but never removed.
export default function LlamaCppBuilds({ refreshKey = 0 }: { refreshKey?: number }) {
  const [builds, setBuilds] = useState<LlamaCppBuild[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function load() {
    try {
      setBuilds(await api.llamacppBuilds());
    } catch (e) {
      setError(errorText(e));
    }
  }

  useEffect(() => {
    void load();
  }, [refreshKey]);

  async function use(b: LlamaCppBuild) {
    setError(null);
    try {
      await api.llamacppSetActive(b.id);
      setMessage(`llama.cpp ${b.tag} is now the build Anvil launches. Restart running engines to use it.`);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function remove(b: LlamaCppBuild) {
    if (!window.confirm(`Delete llama.cpp ${b.tag} from ${b.dir}? It was installed by Anvil; the other builds stay.`)) return;
    setError(null);
    try {
      await api.llamacppRemoveBuild(b.id);
      setMessage(`Removed llama.cpp ${b.tag}.`);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  if (builds !== null && builds.length === 0) return null;

  return (
    <section className="llamacpp-builds">
      <h2>llama.cpp builds</h2>
      <p className="muted">Updates install next to the current build, so you can switch back with one click.</p>
      {error && <div className="notice error">{error}</div>}
      {message && <div className="notice">{message}</div>}
      {builds && (
        <table>
          <thead>
            <tr>
              <th>Build</th>
              <th>Folder</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {builds.map((b) => (
              <tr key={b.id}>
                <td className="mono">{b.tag}</td>
                <td className="mono muted">{b.dir}</td>
                <td>
                  {b.active && <span className="pill ok">active</span>} {!b.managed && <span className="pill">external</span>}
                </td>
                <td>
                  {!b.active && <button onClick={() => void use(b)}>Use {b.tag}</button>}{" "}
                  {!b.active && b.managed && (
                    <button className="danger" onClick={() => void remove(b)}>
                      Remove {b.tag}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
