// Settings > About: where the logs are, a button that opens that folder, and one that writes a
// diagnostics file (redacted) to attach to a bug report.
import { useEffect, useState } from "react";
import { api, type DiagnosticsInfo } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Notice } from "../ui";
import { ReportProblemButton } from "./ReportProblem";
import { rich, t } from "../../lib/i18n";

export function DiagnosticsPanel() {
  const [info, setInfo] = useState<DiagnosticsInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ path: string; copied: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => api.diagnosticsInfo())
      .then((d) => { if (live) setInfo(d); })
      .catch((e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, []);

  async function openLogs() {
    if (!info) return;
    setError(null);
    try {
      await api.revealPath(info.log_file);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function makeBundle() {
    setBusy(true);
    setError(null);
    try {
      const b = await api.diagnosticsBundle();
      let copied = false;
      try {
        await navigator.clipboard?.writeText(b.text);
        copied = !!navigator.clipboard;
      } catch {
        copied = false;
      }
      setMade({ path: b.path, copied });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div id="settings-diagnostics" className="stack" style={{ gap: 8 }}>
      <dl className="dl">
        <dt>{t("Logs")}</dt>
        <dd className="mono">{t("Logs and crash notes: {logs_dir}", { logs_dir: info?.logs_dir ?? "" })}</dd>
      </dl>
      <div className="row">
        <Button icon="folder" onClick={() => void openLogs()} disabled={!info}>{t("Open logs folder")}</Button>
        <Button icon="share" onClick={() => void makeBundle()} loading={busy}>{t("Create diagnostics file")}</Button>
        <ReportProblemButton />
      </div>
      {made && (
        <Notice tone="success">
          {made.copied ? rich("Saved {path} and copied it to the clipboard. It lists the version, the machine, the engines, settings and recent logs, without your home folder, install id or remote hosts. Read it before you share it.", { path: <code>{made.path}</code> }) : rich("Saved {path}. It lists the version, the machine, the engines, settings and recent logs, without your home folder, install id or remote hosts. Read it before you share it.", { path: <code>{made.path}</code> })}{" "}
          <button type="button" className="link-button" onClick={() => void api.revealPath(made.path).catch((e) => setError(errorText(e)))}>{t("Show file")}</button>
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
