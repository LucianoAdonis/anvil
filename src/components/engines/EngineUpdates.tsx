import { useEffect, useState } from "react";
import { api, type UpdateCheck, type UpdateState } from "../../lib/api";
import { errorText } from "../../lib/format";
import EngineIcon from "../EngineIcon";
import { engineMeta } from "../engineMeta";
import { Badge, Button, Notice, Section, TableWrap, type Tone } from "../ui";

const LABEL: Record<UpdateState, [Tone, string]> = {
  up_to_date: ["ok", "Up to date"],
  update_available: ["warn", "Update available"],
  newer: ["neutral", "Newer than the latest release"],
  not_installed: ["neutral", "Not installed"],
  unknown: ["neutral", "Unknown"],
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
    <Section
      title="Engine versions"
      hint="Checked against each project's official releases"
      actions={
        <Button size="sm" icon="refresh" onClick={() => void check()} disabled={checking}>
          {checking ? "Checking..." : "Check for updates"}
        </Button>
      }
    >
      <div className="engine-updates">
        {error && <Notice tone="error">{error}</Notice>}
        {checks && (
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Engine</th>
                  <th>Installed</th>
                  <th>Latest</th>
                  <th>Status</th>
                  <th><span className="sr-only">Action</span></th>
                </tr>
              </thead>
              <tbody>
                {checks.map((c) => {
                  const [tone, text] = LABEL[c.state];
                  const meta = engineMeta(c.kind);
                  return (
                    <tr key={c.kind}>
                      <td>
                        <div className="cell-flex">
                          <EngineIcon monogram={meta.monogram} color={meta.color} size={24} />
                          <span className="cell-main">{c.name}</span>
                        </div>
                      </td>
                      <td className="mono">{c.installed ?? "none"}</td>
                      <td className="mono" title={c.source}>
                        {c.latest ?? "unknown"}
                      </td>
                      <td>
                        <Badge tone={tone} dot={tone !== "neutral"}>{text}</Badge>
                        {c.latest === null && <span className="small subtle"> {c.source}</span>}
                      </td>
                      <td className="actions">
                        {c.state === "update_available" && c.kind === "llamacpp" && onUpdate ? (
                          <Button size="sm" variant="primary" icon="download" onClick={() => onUpdate(c.kind)}>Install {c.latest}</Button>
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
          </TableWrap>
        )}
      </div>
    </Section>
  );
}
