// MCP settings for one app (LM Studio, Claude Code, OpenCode, Continue, Cline, Zed), generated
// from the servers enabled on the Tools page. Shown on the Tools page and under a tool's setup
// on the Integrations page. Saving merges into the file and backs up the old one.
import { useEffect, useState } from "react";
import { toolsApi, type McpClientConfig as Config, type McpClientId } from "../../lib/api";
import { errorText } from "../../lib/format";
import { FileBlock } from "../integrations/ConfigFile";
import { Notice, Toggle } from "../ui";
import { t } from "../../lib/i18n";

export const MCP_CLIENT_IDS: McpClientId[] = ["lm-studio", "claude-code", "opencode", "continue", "cline", "zed"];

export function isMcpClient(id: string): id is McpClientId {
  return (MCP_CLIENT_IDS as string[]).includes(id);
}

export function McpClientConfig({ client, heading = true }: { client: McpClientId; heading?: boolean }) {
  return <ClientSettings key={client} client={client} heading={heading} />;
}

function ClientSettings({ client, heading }: { client: McpClientId; heading: boolean }) {
  const [retry, setRetry] = useState(0);
  const [answer, setAnswer] = useState<{ cfg: Config; client: McpClientId; secrets: boolean } | null>(null);
  const [secrets, setSecrets] = useState(false);
  const cfg = answer?.client === client && answer.secrets === secrets ? answer.cfg : null;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setError(null);
    setAnswer(null);
    toolsApi.clientRender(client, secrets).then(c => {
      if (!live) return;
      if (c.client !== client) setError(t("These settings belong to a different client."));
      else setAnswer({ cfg: c, client, secrets });
    }, e => { if (live) setError(secrets ? t("Cannot render settings with keys.") : errorText(e)); });
    return () => { live = false; };
  }, [client, secrets, retry]);

  if (!cfg) return error ? <Notice tone="error">
    {error} <button className="link-button" type="button" onClick={() => { setSecrets(false); setRetry(n => n + 1); }}>
      {t("Retry without keys")}
    </button>
  </Notice> : null;
  return (
    <section className="section stack" aria-label={cfg.title}>
      {heading && (
        <div className="section-head" style={{ marginBottom: 0 }}>
          <h2>{cfg.title}</h2>
        </div>
      )}
      <p className="small muted" style={{ margin: 0 }}>
        {cfg.servers.length > 0 ? cfg.servers.length === 1 ? t("From the {n} server enabled on the Tools page: {servers}.", { n: cfg.servers.length, servers: cfg.servers.join(", ") }) : t("From the {n} servers enabled on the Tools page: {servers}.", { n: cfg.servers.length, servers: cfg.servers.join(", ") }) : t("No servers are enabled on the Tools page yet.")}
      </p>
      <Toggle label={t("Include API keys in the file")} hint={t("Off keeps keys, custom environment values and private service URLs as references or placeholders.")} checked={secrets} onChange={(e) => setSecrets(e.target.checked)} />
      {secrets && <Notice tone="warn">{t("These settings can include private keys and service URLs. Check the destination before copying or saving.")}</Notice>}
      {cfg.commands.length > 0 && (
        <div className="stack">
          <span className="small muted">{t("Or add them with the app's own command:")}</span>
          <pre className="console" tabIndex={0} role="region" aria-label={t("Commands")}>{cfg.commands.join("\n")}</pre>
        </div>
      )}
      {cfg.files.map((f, i) => (
        <FileBlock key={`${client}-${i}-${secrets}`} file={f} index={i} sensitive={secrets}
          onReview={(idx, path) => toolsApi.clientReview(client, secrets, path, idx)}
          onSave={(idx, path, revision) => toolsApi.clientWrite(client, secrets, path, idx, revision)} />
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
