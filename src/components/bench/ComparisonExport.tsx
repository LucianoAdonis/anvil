import { t } from "../../lib/i18n";
import { useState } from "react";
import { api } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button } from "../ui";

/** Save exactly the reviewed text. No access to the raw runs or their identifiers. */
export function ComparisonExport({ text }: { text: string }) {
  const [busy, setBusy] = useState<"copy" | "save" | null>(null);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");

  async function write(action: "copy" | "save") {
    setBusy(action);
    setError("");
    setDone("");
    try {
      if (action === "copy") {
        if (!navigator.clipboard?.writeText) throw new Error(t("Clipboard unavailable. Select the preview and copy it manually."));
        await navigator.clipboard.writeText(text);
        setDone(t("Copied the redacted comparison."));
      } else {
        const path = await api.exportSave("anvil-comparison.md", new Blob([text], { type: "text/markdown" }));
        setDone(t("Saved to {path}", { path }));
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <details>
      <summary>{t("Export a redacted comparison")}</summary>
      <div className="stack">
        <p className="small muted">{t("Includes engine names, thinking, slots and results for the full comparison, even when filtered. Omits model names, IDs, paths, addresses, hardware, labels, answers and warning text. Nothing is uploaded.")}</p>
        <pre className="markdown" aria-label={t("Markdown preview")}>{text}</pre>
        <div className="row">
          <Button icon="copy" size="sm" onClick={() => void write("copy")} disabled={busy === "save"} loading={busy === "copy"}>{t("Copy Markdown")}</Button>
          <Button icon="download" size="sm" onClick={() => void write("save")} disabled={busy === "copy"} loading={busy === "save"}>{t("Save Markdown")}</Button>
        </div>
        {done && <span className="small muted" role="status">{done}</span>}
        {error && <div className="notice error" role="alert">{error}</div>}
      </div>
    </details>
  );
}
