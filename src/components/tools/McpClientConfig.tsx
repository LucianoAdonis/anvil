// MCP settings for one app (LM Studio, Claude Code, OpenCode, Continue, Cline, Zed), generated
// from the servers enabled on the Tools page. Shown on the Tools page and under a tool's setup
// on the Integrations page. Saving merges into the file and backs up the old one.
import { useEffect, useState } from "react";
import { toolsApi, type McpClientConfig as Config, type McpClientId } from "../../lib/api";
import { errorText } from "../../lib/format";
import { FileBlock } from "../../pages/Integrations";
import { Notice, Toggle } from "../ui";

export const MCP_CLIENT_IDS: McpClientId[] = ["lm-studio", "claude-code", "opencode", "continue", "cline", "zed"];

export function isMcpClient(id: string): id is McpClientId {
  return (MCP_CLIENT_IDS as string[]).includes(id);
}

export function McpClientConfig({ client, heading = true }: { client: McpClientId; heading?: boolean }) {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [secrets, setSecrets] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setError(null);
    toolsApi.clientRender(client, secrets).then((c) => { if (live) setCfg(c); }).catch((e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [client, secrets]);

  if (error) return <Notice tone="error">{error}</Notice>;
  if (!cfg) return null;
  return (
    <section className="section stack" aria-label={cfg.title}>
      {heading && (
        <div className="section-head" style={{ marginBottom: 0 }}>
          <h2>{cfg.title}</h2>
        </div>
      )}
      <p className="small muted" style={{ margin: 0 }}>
        {cfg.servers.length > 0 ? `From the ${cfg.servers.length} server${cfg.servers.length === 1 ? "" : "s"} enabled on the Tools page: ${cfg.servers.join(", ")}.` : "No servers are enabled on the Tools page yet."}
      </p>
      <Toggle label="Include API keys in the file" hint="Off: keys are written as a reference to an environment variable, or as a placeholder." checked={secrets} onChange={(e) => setSecrets(e.target.checked)} />
      {cfg.commands.length > 0 && (
        <div className="stack">
          <span className="small muted">Or add them with the app's own command:</span>
          <pre className="console" tabIndex={0} role="region" aria-label="Commands">{cfg.commands.join("\n")}</pre>
        </div>
      )}
      {cfg.files.map((f, i) => (
        <FileBlock key={`${client}-${i}-${secrets}`} file={f} index={i} onSave={(idx, path) => toolsApi.clientWrite(client, secrets, path, idx)} />
      ))}
      {cfg.notes.length > 0 && (
        <Notice tone="info">
          <ul style={{ margin: 0 }}>
            {cfg.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </Notice>
      )}
    </section>
  );
}
