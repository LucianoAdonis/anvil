import { useState } from "react";
import { api, type DataArea, type DataAudit, type DataIssue } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { Button, Notice, TableWrap } from "../ui";
import { msg, t } from "../../lib/i18n";

const areas: Record<DataArea, string> = {
  home: msg("Data folder"), settings: msg("Settings"), backup: msg("Previous settings"),
  profiles: msg("Profiles"), results: msg("Results"), library: msg("Chat library"), chats: msg("Chats"),
};
const issues: Record<DataIssue, string> = {
  unavailable: msg("Could not read. Check the folder and permissions."),
  skipped: msg("Skipped a link or unexpected file type."),
  limit: msg("Scan limit reached. Some records were skipped."),
  invalid: msg("Could not parse or validate. Check the original before restoring."),
  unsupported: msg("Unknown result format. Check the Anvil version that created it."),
  wrong_file: msg("Filename differs from the record ID or profile name."),
  duplicate: msg("Repeated profile name, folder ID or memory ID. Check for conflicts before moving."),
  unresolved_baseline: msg("Baseline unverified in this scan. Keep the original run with its repeat."),
  cycle: msg("Repeat links form a loop. Check the original result files."),
  unresolved_folder: msg("Folder unverified in this scan. Keep the chat library with the conversations."),
};

const areaKeys = Object.keys(areas) as DataArea[];
const issueKeys = Object.keys(issues) as DataIssue[];

/** Only the fixed vocabulary and nonnegative counts may go on the clipboard. */
export function dataSummary(report: DataAudit): DataAudit {
  const count = (n: number) => {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(t("Invalid data check. Run it again."));
    return n;
  };
  return Object.fromEntries(areaKeys.map(key => {
    const { files, readable, bytes, issues: findings } = report[key];
    if (Object.keys(findings).some(name => !Object.prototype.hasOwnProperty.call(issues, name))) throw new Error(t("Unknown finding. Update Anvil and check again."));
    const flags = issueKeys.flatMap(code => findings[code] ? [[code, count(findings[code])]] : []);
    return [key, { files: count(files), readable: count(readable), bytes: count(bytes), issues: Object.fromEntries(flags) }];
  })) as DataAudit;
}

function Findings({ report }: { report: DataAudit }) {
  const flagged = areaKeys.flatMap(key => issueKeys.flatMap(code => {
    const count = report[key].issues[code];
    return count ? [<li key={key + code}><strong>{t(areas[key])} ({count})</strong> {t(issues[code])}</li>] : [];
  }));
  const unavailable = Object.keys(report.home.issues).length > 0;
  return (
    <>
      <div role="status">
        {flagged.length ? <Notice tone="warn">{t("Review before moving your data.")}<ul>{flagged}</ul></Notice>
          : <Notice tone="success">{t("No issues found in the checked records.")}</Notice>}
      </div>
      {!unavailable && <>
        <TableWrap>
          <table aria-label={t("Saved data inventory")}>
            <thead><tr><th>{t("Local records")}</th><th>{t("Readable")}</th><th>{t("On disk")}</th></tr></thead>
            <tbody>{areaKeys.filter(key => key !== "home").map(key => (
              <tr key={key}>
                <th scope="row">{t(areas[key])}</th>
                <td className="num">{t("{readable} of {files}", { readable: report[key].readable, files: report[key].files })}</td>
                <td className="num">{bytes(report[key].bytes)}</td>
              </tr>
            ))}</tbody>
          </table>
        </TableWrap>
        <p className="muted">{t("The transfer below covers profiles and settings. Keep separate copies of results, chats and the chat library. Previous settings are optional.")}</p>
      </>}
    </>
  );
}

export function DataCheck() {
  const [report, setReport] = useState<DataAudit | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copy, setCopy] = useState<"ready" | "pending" | "done" | "failed">("ready");

  async function check() {
    setBusy(true);
    setReport(null);
    setError("");
    setCopy("ready");
    try { setReport(dataSummary(await api.auditData())); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  async function copySummary() {
    if (!report) return;
    setCopy("pending");
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopy("done");
    } catch { setCopy("failed"); }
  }

  return (
    <details>
      <summary>{t("Check saved data before a backup")}</summary>
      <p>{t("Read local settings, profiles, benchmark results and chats without changing them. Chat presets, models and logs are excluded. Limits apply at 32 MiB per file, 512 MiB total and 20,000 entries per folder.")}</p>
      <div className="row">
        <Button onClick={() => void check()} loading={busy} disabled={copy === "pending"}>{report ? t("Check again") : t("Check saved data")}</Button>
        {report && <Button onClick={() => void copySummary()} loading={copy === "pending"}>{t("Copy counts as JSON")}</Button>}
      </div>
      {copy === "done" && <p role="status">{t("Copied counts without names, paths or contents.")}</p>}
      {copy === "failed" && <Notice tone="warn">{t("Clipboard unavailable. Review the counts here.")}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {report && <Findings report={report} />}
    </details>
  );
}
