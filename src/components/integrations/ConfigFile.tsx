import { createContext, useContext, useRef, useState } from "react";
import type { ConfigReview, GeneratedFile, WriteOutcome } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Chip, Icon, Notice, TableWrap } from "../ui";
import "./integrationTools.css";

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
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
      {notice === "done" ? "Copied" : label}
    </Button>
    {notice === "failed" && <span role="alert" className="small">Clipboard unavailable. Select the visible text to copy it.</span>}
  </>;
}

const labels = {
  missing: "Add", match: "Matches", different: "Change value", structure: "Replace group or list",
};
const actions = {
  create: "Create a file", replace: "Replace the entire file", merge: "Merge into existing settings", unchanged: "Already matches",
};
const confirm = { create: "Create file", merge: "Save merge", replace: "Replace file", unchanged: "No changes" };

function FileReview({ info }: { info: ConfigReview }) {
  const [different, setDifferent] = useState(false);
  const changes = info.changes.filter(c => !different || c.state !== "match");
  const count = info.changes.filter(c => c.state !== "match").length;
  return <section aria-label="File review" className="integration-review stack">
    <strong>{actions[info.action]}</strong>
    <p className="mono">{info.path}</p>
    <p className="small muted">
      {info.previous_bytes == null ? "New destination" : info.previous_bytes + " bytes on disk"}
      {info.action !== "unchanged" && " · " + info.proposed_bytes + " bytes proposed"}
    </p>
    {info.changes.length > 0 && <>
      <div className="row small">
        <span>{count} of {info.changes.length} fields differ · {info.kept} unrelated settings kept</span>
        <label className="row"><input type="checkbox" checked={different} onChange={e => setDifferent(e.target.checked)} />Only differences</label>
      </div>
      {changes.length ? <TableWrap maxHeight={190}>
        <table className="small" aria-label="Configuration differences">
          <thead><tr><th>Generated field</th><th>Effect</th></tr></thead>
          <tbody>{changes.map(c => <tr key={c.field}>
            <td className="mono">{c.field}</td><td>{labels[c.state]}</td>
          </tr>)}</tbody>
        </table>
      </TableWrap> : <p className="small">All fields match.</p>}
      <p className="small muted">Existing values stay private. Lists are replaced as a whole. A merge can change formatting.</p>
    </>}
    {info.action === "replace" && <Notice tone="warn">This format cannot be merged. The generated content will replace all existing settings.</Notice>}
    {info.backup && <p className="small">Backup before saving <code>{info.backup}</code></p>}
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
    "Close the client and keep a copy of any later edits before undoing this change.",
    backup ? "Copy the backup back to the original location. Keep the backup until you verify the client." :
      "Anvil created a new file. Move it aside only if you no longer need it.",
    "File: " + path,
    ...(backup ? ["Backup: " + backup] : []),
    "Reopen the client and check the selected provider and model.",
  ].join("\n");
  return <div className="small">
    <pre className="integration-steps">{steps}</pre>
    <CopyButton text={steps} label="Copy recovery steps" />
  </div>;
}

/** Only paths and outcomes for this visit. Never retain the model, key or generated text. */
export function SaveHistory({ receipts }: { receipts: Receipt[] }) {
  if (!receipts.length) return null;
  return <details className="card integration-tools">
    <summary>Saved files and recovery ({receipts.length})</summary>
    <p className="small muted">Latest first for this page visit. Paths are private. For repeated edits, undo the most recent change first.</p>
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
        setError("The generated settings changed. Reopen this setup before reviewing it again.");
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

  return <div className="card code-file integration-tools" aria-label={"File " + file.path_hint}>
    <div className="code-head">
      <Icon name="file" size={15} />
      <code className="mono">{file.path_hint}</code>
      <Chip>{file.language}</Chip>
      {file.merge && <Badge>merges</Badge>}
      <span className="spacer" />
      <CopyButton text={file.content} />
      {canSave && <Button size="sm" icon="download" aria-expanded={editing} disabled={busy === "save"}
        onClick={() => { reset(); setEditing(!editing); }}>Save to file</Button>}
    </div>
    <pre className="console" tabIndex={0}>{file.content}</pre>
    {editing && <div className="integration-save stack">
      <label className="stack small">Save path
        <input aria-label="Save path" value={path} spellCheck={false} autoComplete="off" disabled={busy === "save"}
          onChange={e => { reset(); setPath(e.target.value); }} />
      </label>
      <p className="small muted">Review reads this file locally. Check the full path before saving. Choose an existing folder.</p>
      {sensitive && <Notice tone="warn">Settings may include plain text credentials. Choose a private destination outside shared folders.</Notice>}
      {review && <FileReview key={review.revision} info={review} />}
      <div className="row">
        <Button size="sm" disabled={!path.trim() || !!busy} loading={busy === "review"} onClick={() => void inspect()}>
          {review || result ? "Check again" : "Review file"}
        </Button>
        {review && !review.blocked && review.action !== "unchanged" && <Button variant="primary" size="sm" disabled={!!busy}
          loading={busy === "save"} onClick={() => void save()}>{confirm[review.action]}</Button>}
      </div>
      {result && <div>
        <Notice tone="success">{result.unchanged ? "No changes needed." :
          `Saved ${result.path}${result.merged ? " (merged into the existing file)" : ""}.${result.backup ? " Previous file kept at " + result.backup + "." : ""}`}</Notice>
        {!result.unchanged && <details>
          <summary>How to undo this change</summary>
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
