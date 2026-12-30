import { useEffect, useMemo, useState } from "react";
import { api, benchApi } from "../../lib/api";
import type { CheckStudyReport } from "../../lib/checkStudy";
import { Button, Notice, Select } from "../ui";
import { StudyMatrix } from "./StudyMatrix";
import { StudyOverview } from "./StudyOverview";
import "./checkStudy.css";
import { t } from "../../lib/i18n";

function SummaryExport({ markdown }: { markdown: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function share(save: boolean) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      if (save) {
        await api.exportSave("anvil-check-study.md", new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
        setMessage(t("Saved the check summary."));
      } else {
        await navigator.clipboard.writeText(markdown);
        setMessage(t("Copied the check summary."));
      }
    } catch {
      setMessage(save ? t("Could not save the summary. Check the export folder.") : t("Could not copy the summary. Select the text to copy it manually."));
    } finally {
      setBusy(false);
    }
  }
  return <details>
    <summary>{t("Review and export counts")}</summary>
    <div className="stack">
      <p>
        {t("Includes all shown trials and groups regardless of task filters. Excludes dates, item IDs, machine details, model names, prompts, answers, tool calls and code. Check the text before copying or saving.")}
      </p>
      <pre className="markdown" tabIndex={0}>{markdown}</pre>
      <div className="row">
        <Button disabled={busy} size="sm" onClick={() => void share(false)}>{t("Copy counts")}</Button>
        <Button disabled={busy} size="sm" onClick={() => void share(true)}>{t("Save counts as Markdown")}</Button>
        <span role="status">{message}</span>
      </div>
    </div>
  </details>;
}

/** Never echo raw bridge or filesystem errors. */
function failure(error: unknown) {
  const text = typeof error === "string" ? error : "";
  if (text.includes("thinking request")) return t("Thinking evidence is missing, mixed or conflicts with the recorded request. Choose another check.");
  if (text.includes("setup information")) return t("The recorded engine settings conflict. Choose a verified setup.");
  if (text.includes("task records")) return t("The saved items or totals disagree with the built-in check. Choose another result.");
  if (text.includes("no longer available")) return t("This check is no longer available. Reopen saved results.");
  return t("Could not study this result. Choose a local Anvil check with a supported version and complete setup evidence.");
}

function Panel({ id }: { id: string }) {
  const [limit, setLimit] = useState(5);
  const [cleanOnly, setCleanOnly] = useState(false);
  const [revision, setRevision] = useState(0);
  const request = useMemo(() => ({ id, limit, cleanOnly, revision }), [id, limit, cleanOnly, revision]);
  const [answer, setAnswer] = useState<{ request: typeof request; data?: CheckStudyReport; error?: string }>();
  const current = answer?.request === request ? answer : undefined;
  const report = current?.data;

  useEffect(() => {
    let live = true;
    benchApi.checkStudy(request.id, request.limit, request.cleanOnly)
      .then(data => { if (live) setAnswer({ request, data }); })
      .catch(error => { if (live) setAnswer({ request, error: failure(error) }); });
    return () => { live = false; };
  }, [request]);

  return <div className="stack">
    <p>{t("Read matching local checks up to the selected result. This view uses saved records only and never sends a request to a model.")}</p>
    {!report?.preview && <div className="row">
      <Select label={t("Trial limit")} value={limit} onChange={e => setLimit(Number(e.target.value))}>
        {[3,5,10,20].map(n => <option key={n} value={n}>{t("{n} most recent", { n })}</option>)}
      </Select>
      <label className="check">
        <input type="checkbox" checked={cleanOnly} onChange={e => setCleanOnly(e.target.checked)} />
        {t("Hide diagnostic trials")}
      </label>
      <Button size="sm" variant="ghost" onClick={() => setRevision(n => n+1)}>{t("Reload saved checks")}</Button>
    </div>}
    {!current && <p role="status">{t("Reading local check history…")}</p>}
    {current?.error && <Notice tone="error">{current.error}</Notice>}
    {report && <>
      <StudyOverview report={report} />
      {report.trials.length > 0 ? <>
        <StudyMatrix report={report} />
        {!report.preview && <SummaryExport markdown={report.markdown} />}
      </> : <p>{t("No eligible trials in this window. Show diagnostic trials to inspect incomplete or noisy results.")}</p>}
    </>}
  </div>;
}

export function CheckStudy({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return <details className="card bench-inspector check-study" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{t("Study repeated checks")}</summary>
    {open && <Panel key={id} id={id} />}
  </details>;
}
