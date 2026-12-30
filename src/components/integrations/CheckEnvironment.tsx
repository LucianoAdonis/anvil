import { useState } from "react";
import { api, type EnvironmentReport, type IntegrationEndpoint, type ToolId } from "../../lib/api";
import { Button, Notice, TableWrap, TextArea } from "../ui";
import { msg, t } from "../../lib/i18n";

const states = {
  match: msg("Matches"), different: msg("Different value"), missing: msg("Missing"), repeated: msg("Repeated assignment"),
  unverified: msg("Cannot verify expression"), present: msg("Key present, value unchecked"), empty: msg("Empty"),
};

export function CheckEnvironment({ tool, endpoint }: { tool: ToolId; endpoint: IntegrationEndpoint }) {
  const [text, setText] = useState("");
  const [report, setReport] = useState<EnvironmentReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [onlyIssues, setOnlyIssues] = useState(true);
  const issues = report?.entries.filter(e => e.state !== "match" && e.state !== "present") ?? [];
  const rows = onlyIssues ? issues : report?.entries ?? [];

  async function check() {
    if (busy || !text.trim()) return;
    setBusy(true);
    setText("");
    setError("");
    setReport(null);
    try {
      setReport(await api.integrationEnvironment(tool, { ...endpoint, api_key: null }, text));
    } catch { setError(t("Could not check this text. Try again with up to 128 KiB of variable assignments in the desktop app.")); }
    finally { setBusy(false); }
  }

  return <details className="integration-tools">
    <summary>{t("Check existing environment variables")}</summary>
    <div className="stack integration-save">
      <p className="small">
        {t("Paste only this client’s settings. Use NAME=value lines or the generated Bash or PowerShell assignments. Remove personal credentials first. Anvil checks variable names and literal values locally, clears the input and never runs pasted commands.")}
      </p>
      <TextArea label={t("Existing assignments")} value={text} rows={4} spellCheck={false} disabled={busy} autoComplete="off"
        autoCapitalize="off" autoCorrect="off" onChange={e => { setText(e.target.value); setReport(null); setError(""); }} />
      <div className="row">
        <Button size="sm" onClick={() => void check()} loading={busy} disabled={!text.trim() || busy}>{t("Check assignments")}</Button>
        <Button size="sm" onClick={() => { setText(""); setReport(null); setError(""); }} disabled={busy}>{t("Clear check")}</Button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {report && <>
        <p role="status" className="small">{t("{n} of {n2} variables need attention. {ignored} other lines ignored.", { n: issues.length, n2: report.entries.length, ignored: report.ignored })}</p>
        <label className="row small"><input type="checkbox" checked={onlyIssues} onChange={e => setOnlyIssues(e.target.checked)} />{t("Only issues")}</label>
        {rows.length > 0 && <TableWrap maxHeight={240}>
          <table aria-label={t("Environment check")} className="small">
            <thead><tr><th>{t("Variable")}</th><th>{t("Finding")}</th></tr></thead>
            <tbody>{rows.map(e => <tr key={e.name}><td className="mono">{e.name}</td><td>{t(states[e.state])}</td></tr>)}</tbody>
          </table>
        </TableWrap>}
        <p className="small muted">{t("Check shell startup files and project overrides for conflicting values. Keys are checked for presence only. This does not read the active shell.")}</p>
      </>}
    </div>
  </details>;
}
