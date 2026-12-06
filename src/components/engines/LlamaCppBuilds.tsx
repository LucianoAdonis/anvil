import { useEffect, useState } from "react";
import { api, type LlamaCppBuild } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Notice, Section, TableWrap } from "../ui";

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
    <Section title="llama.cpp builds" hint="Updates install next to the current build, so you can switch back with one click. Builds you compile or unpack yourself: add their folder in Settings.">
      <div className="llamacpp-builds">
        {error && <Notice tone="error">{error}</Notice>}
        {message && <Notice tone="success">{message}</Notice>}
        {builds && (
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Build</th>
                  <th>Folder</th>
                  <th>Status</th>
                  <th><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {builds.map((b) => (
                  <tr key={b.id}>
                    <td className="mono cell-main">{b.tag}</td>
                    <td className="mono small muted">{b.dir}</td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        {b.active && <Badge tone="ok" dot>active</Badge>}
                        {!b.managed && <Badge>external</Badge>}
                      </div>
                    </td>
                    <td className="actions">
                      <div className="row">
                        {!b.active && <Button size="sm" icon="check" onClick={() => void use(b)}>Use {b.tag}</Button>}
                        {!b.active && b.managed && (
                          <Button size="sm" variant="danger" icon="trash" onClick={() => void remove(b)}>
                            Remove {b.tag}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
    </Section>
  );
}
