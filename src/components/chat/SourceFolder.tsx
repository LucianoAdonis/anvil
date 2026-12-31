// The folder a chat asks about, above the message box: pick one, see what Anvil reads of it, take it
// off again. The parts themselves are picked when a message is sent (src/lib/sourceFolder.ts).
import { useEffect, useState } from "react";
import { sourceApi, type SourceSummary } from "../../lib/api";
import { errorText, num } from "../../lib/format";
import { fromData } from "../../lib/fromData";
import { t } from "../../lib/i18n";
import { openSource } from "../../lib/sourceFolder";
import { Icon, Notice } from "../ui";

export function SourceFolderBar({ path, away, explain, onChange }: {
  path: string | null;
  /** Where the parts are sent when that is not this PC; "" for a hosted model (`sentTo`). */
  away: string | null;
  /** Say how it works: before the first message about a folder. */
  explain: boolean;
  onChange: (path: string | null) => void;
}) {
  const [summary, setSummary] = useState<SourceSummary | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSummary(null);
    setError(null);
    setReading(null);
    if (!path) return;
    let current = true;
    openSource(path, (what) => { if (current) setReading(what); })
      .then((s) => { if (current) setSummary(s); })
      .catch((e) => { if (current) setError(errorText(e)); })
      .finally(() => { if (current) setReading(null); });
    return () => { current = false; };
  }, [path]);

  const pick = async () => {
    setError(null);
    try {
      const chosen = await sourceApi.pick(t("Choose a folder to ask about"));
      if (chosen) onChange(chosen);
    } catch (e) {
      setError(errorText(e));
    }
  };

  if (!path) {
    return (
      <div className="source-folder">
        <button type="button" className="link-button" onClick={() => void pick()} title={t("Pick a project or a folder of documents. Anvil only reads it.")}><Icon name="folder" size={13} />{" "}{t("Ask about a folder")}</button>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    );
  }
  const name = summary?.name ?? path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const notes = summary ? [
    summary.files === 1 ? t("1 file") : t("{n} files", { n: num(summary.files) }),
    summary.limited && t("too big to read whole, so only part of it is searched"),
    summary.unreadable > 0 && (summary.unreadable === 1 ? t("1 document has no text Anvil can read") : t("{n} documents have no text Anvil can read", { n: num(summary.unreadable) })),
    summary.private > 0 && (summary.private === 1 ? t("1 file that may hold a password was left out") : t("{n} files that may hold passwords were left out", { n: num(summary.private) })),
  ].filter(Boolean) : [];
  return (
    <div className="source-folder">
      <div className="source-folder-row">
        <Icon name="folder" size={14} />
        <strong className="truncate" title={path}>{name}</strong>
        <span className="subtle" role="status">{reading ? t("Reading {reading}…", { reading }) : notes.join(" · ")}</span>
        <button type="button" className="link-button" onClick={() => void pick()}>{t("Change##verb")}</button>
        <button type="button" className="link-button" onClick={() => onChange(null)} aria-label={t("Stop asking about {name}", { name })}>{t("Remove")}</button>
      </div>
      {error ? <Notice tone="error">{t("{name} cannot be read: {error}", { name, error: fromData(error) })}</Notice>
        : summary?.files === 0 ? <Notice tone="warn">{t("Anvil found no text or documents in this folder.")}</Notice>
        : away !== null ? <Notice tone="warn">{away ? t("This engine is not on this PC. The parts of your files that fit each question are sent to {away}.", { away }) : t("This model runs on its maker's servers. The parts of your files that fit each question are sent there.")}</Notice>
        : explain && <p className="small muted">{t("Each message goes with the parts of these files that fit its words. Anvil only reads them.")}</p>}
    </div>
  );
}
