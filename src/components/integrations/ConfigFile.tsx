import { createContext, useContext, useRef, useState } from "react";
import type { ConfigReview, GeneratedFile, WriteOutcome } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Chip, Icon, Notice, TableWrap } from "../ui";
import "./integrationTools.css";
import { msg, rich, t } from "../../lib/i18n";

export function CopyButton({ text, label = t("Copy") }: { text: string; label?: string }) {
  const [notice, setNotice] = useState<"done" | "failed" | null>(null);
  const sequence = useRef(0);
  async function copy() {
    const n = ++sequence.current;
    try {
      await navigator.clipboard.writeText(text);
      if (sequence.current === n) setNotice("done");
      setTimeout(() => { if (sequence.current === n) setNotice(null); }, 1500);
    } catch { if (sequence.current === n) setNotice("failed"); }
  }
  return <>
    <Button size="sm" variant="ghost" icon={notice === "done" ? "check" : "copy"} onClick={() => void copy()}>
      {notice === "done" ? t("Copied") : label}
    </Button>
    {notice === "failed" && <span role="alert" className="small">{t("Clipboard unavailable. Select the visible text to copy it.")}</span>}
  </>;
}

const labels = {
  missing: msg("Add"), match: msg("Matches"), different: msg("Change value"), structure: msg("Replace group or list"),
};
const actions = {
  create: msg("Create a file"), replace: msg("Replace the entire file"), merge: msg("Merge into existing settings"), unchanged: msg("Already matches"),
};
const confirm = { create: msg("Create file"), merge: msg("Save merge"), replace: msg("Replace file"), unchanged: msg("No changes") };

function FileReview({ info }: { info: ConfigReview }) {
  const [different, setDifferent] = useState(false);
  const changes = info.changes.filter(c => !different || c.state !== "match");
  const count = info.changes.filter(c => c.state !== "match").length;
  return <section aria-label={t("File review")} className="integration-review stack">
    <strong>{t(actions[info.action])}</strong>
    <p className="mono">{info.path}</p>
    <p className="small muted">
      {info.previous_bytes == null ? t("New destination") : t("{previous_bytes} bytes on disk", { previous_bytes: info.previous_bytes })}
      {info.action !== "unchanged" ? ` · ${t("{proposed_bytes} bytes proposed", { proposed_bytes: info.proposed_bytes })}` : ""}
    </p>
    {info.changes.length > 0 && <>
      <div className="row small">
        <span>{t("{count} of {n} fields differ", { count, n: info.changes.length })}{" · "}{t("{kept} unrelated settings kept", { kept: info.kept })}</span>
        <label className="row"><input type="checkbox" checked={different} onChange={e => setDifferent(e.target.checked)} />{t("Only differences")}</label>
      </div>
      {changes.length ? <TableWrap maxHeight={190}>
        <table className="small" aria-label={t("Configuration differences")}>
          <thead><tr><th>{t("Generated field")}</th><th>{t("Effect")}</th></tr></thead>
          <tbody>{changes.map(c => <tr key={c.field}>
            <td className="mono">{c.field}</td><td>{t(labels[c.state])}</td>
          </tr>)}</tbody>
        </table>
      </TableWrap> : <p className="small">{t("All fields match.")}</p>}
      <p className="small muted">{t("Existing values stay private. Lists are replaced as a whole. A merge can change formatting.")}</p>
    </>}
    {info.action === "replace" && <Notice tone="warn">{t("This format cannot be merged. The generated content will replace all existing settings.")}</Notice>}
    {info.backup && <p className="small">{rich("Backup before saving {backup}", { backup: <code>{info.backup}</code> })}</p>}
    {info.blocked && <Notice tone="warn">{info.blocked}</Notice>}
  </section>;
}

export interface Receipt {
  outcome: WriteOutcome;
}

export const ReceiptContext = createContext<((r: Receipt) => void) | null>(null);

function Rollback({ outcome }: Receipt) {
  const { path, backup } = outcome;
  const steps = [
    t("Close the client and keep a copy of any later edits before undoing this change."),
    backup ? t("Copy the backup back to the original location. Keep the backup until you verify the client.") :
      t("Anvil created a new file. Move it aside only if you no longer need it."),
    "File: " + path,
    ...(backup ? ["Backup: " + backup] : []),
    t("Reopen the client and check the selected provider and model."),
  ].join("\n");
  return <div className="small">
    <pre className="integration-steps">{steps}</pre>
    <CopyButton text={steps} label={t("Copy recovery steps")} />
  </div>;
}

/** Only paths and outcomes for this visit. Never retain the model, key or generated text. */
export function SaveHistory({ receipts }: { receipts: Receipt[] }) {
  if (!receipts.length) return null;
  return <details className="card integration-tools">
    <summary>{t("Saved files and recovery ({n})", { n: receipts.length })}</summary>
    <p className="small muted">{t("Latest first for this page visit. Paths are private. For repeated edits, undo the most recent change first.")}</p>
    {receipts.map((r, i) => <details key={receipts.length - i}>
      <summary>{r.outcome.path}</summary>
      <Rollback {...r} />
    </details>)}
  </details>;
}

interface Props {
  file: GeneratedFile;
  index: number;
  onReview?: (index: number, path: string) => Promise<[ConfigReview, GeneratedFile]>;
  onSave: ((index: number, path: string, revision: string) => Promise<WriteOutcome>) | null;
  sensitive?: boolean;
}

export function FileBlock({ file, index, onReview, onSave, sensitive }: Props) {
  const [editing, setEditing] = useState(false);
  const [path, setPath] = useState(file.path_hint);
  const [review, setReview] = useState<ConfigReview | null>(null);
  const [busy, setBusy] = useState<"review" | "save" | null>(null);
  const [result, setResult] = useState<WriteOutcome | null>(null);
  const [error, setError] = useState("");
  const version = useRef(0);
  const writing = useRef(false);
  const record = useContext(ReceiptContext);
  const canSave = !!onSave && !!onReview && ["json", "yaml", "python", "typescript"].includes(file.language);

  function reset() {
    version.current++;
    setReview(null);
    setError("");
    setResult(null);
    setBusy(null);
  }

  async function inspect() {
    if (!onReview || !path.trim() || busy) return;
    reset();
    const n = version.current;
    setBusy("review");
    try {
      const [next, regenerated] = await onReview(index, path.trim());
      if (n !== version.current) return;
      if (!regenerated || generatedDiffers(file, regenerated)) {
        setError(t("The generated settings changed. Reopen this setup before reviewing it again."));
      } else setReview(next);
    } catch (e) {
      if (n === version.current) setError(errorText(e));
    } finally { if (n === version.current) setBusy(null); }
  }

  async function save() {
    if (writing.current || !onSave || !review || review.blocked || review.action === "unchanged") return;
    writing.current = true;
    setBusy("save");
    setError("");
    try {
      const outcome = await onSave(index, path.trim(), review.revision);
      setResult(outcome);
      if (!outcome.unchanged) record?.({ outcome });
    } catch (e) { setError(errorText(e)); }
    finally {
      setReview(null);
      setBusy(null);
      writing.current = false;
    }
  }

  return <div className="card code-file integration-tools" aria-label={t("File {path_hint}", { path_hint: file.path_hint })}>
    <div className="code-head">
      <Icon name="file" size={15} />
      <code className="mono">{file.path_hint}</code>
      <Chip>{file.language}</Chip>
      {file.merge && <Badge>{t("merges")}</Badge>}
      <span className="spacer" />
      <CopyButton text={file.content} />
      {canSave && <Button size="sm" icon="download" aria-expanded={editing} disabled={busy === "save"}
        onClick={() => { reset(); setEditing(!editing); }}>{t("Save to file")}</Button>}
    </div>
    <pre className="console" tabIndex={0}>{file.content}</pre>
    {editing && <div className="integration-save stack">
      <label className="stack small">
        {t("Save path")}
        <input aria-label={t("Save path")} value={path} spellCheck={false} autoComplete="off" disabled={busy === "save"}
          onChange={e => { reset(); setPath(e.target.value); }} />
      </label>
      <p className="small muted">{t("Review reads this file locally. Check the full path before saving. Choose an existing folder.")}</p>
      {sensitive && <Notice tone="warn">{t("Settings may include plain text credentials. Choose a private destination outside shared folders.")}</Notice>}
      {review && <FileReview key={review.revision} info={review} />}
      <div className="row">
        <Button size="sm" disabled={!path.trim() || !!busy} loading={busy === "review"} onClick={() => void inspect()}>
          {(review || result) ? t("Check again") : t("Review file")}
        </Button>
        {review && !review.blocked && review.action !== "unchanged" && <Button variant="primary" size="sm" disabled={!!busy}
          loading={busy === "save"} onClick={() => void save()}>{t(confirm[review.action])}</Button>}
      </div>
      {result && <div>
        <Notice tone="success">
          {result.unchanged ? t("No changes needed.") : result.merged ? result.backup ? t("Saved {path} (merged into the existing file). Previous file kept at {backup}.", { path: result.path, backup: result.backup }) : t("Saved {path} (merged into the existing file).", { path: result.path }) : result.backup ? t("Saved {path}. Previous file kept at {backup}.", { path: result.path, backup: result.backup }) : t("Saved {path}.", { path: result.path })}
        </Notice>
        {!result.unchanged && <details>
          <summary>{t("How to undo this change")}</summary>
          <Rollback outcome={result} />
        </details>}
      </div>}
      {error && <Notice tone="error">{error}</Notice>}
    </div>}
  </div>;
}

function generatedDiffers(left: GeneratedFile, right: GeneratedFile) {
  return left.content !== right.content || left.language !== right.language || left.path_hint !== right.path_hint || left.merge !== right.merge;
}
