// One button for every place a problem shows: Settings > About, the crash banner and the
// error fallback. See src/lib/reportProblem.ts.
import { t } from "../../lib/i18n";
import { useState } from "react";
import { errorText } from "../../lib/format";
import { reportProblem, type IssueArea } from "../../lib/reportProblem";
import { Button } from "../ui";

export function ReportProblemButton({ area, what, logs, size, variant }: { area?: IssueArea; what?: string; logs?: string; size?: "sm" | "md"; variant?: "ghost" }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setNote(null);
    try {
      const r = await reportProblem({ area, what, logs });
      setNote(
        r.path
          ? r.copied
            ? t("Opened a bug report in your browser. The diagnostics file is on your clipboard and shown in its folder: read it, then paste or attach what you want to share.")
            : t("Opened a bug report in your browser. The diagnostics file is shown in its folder: read it, then attach what you want to share.")
          : t("Opened a bug report in your browser. The diagnostics file could not be written; attach logs from Settings > About if you can."),
      );
    } catch (e) {
      setNote(t("Could not open the bug report: {why}", { why: errorText(e) }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button size={size} variant={variant} icon="share" loading={busy} onClick={() => void go()}>{t("Report a problem")}</Button>
      {note && <span className="small muted" role="status">{note}</span>}
    </>
  );
}
