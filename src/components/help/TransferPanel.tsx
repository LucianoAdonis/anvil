import { useState } from "react";
import { uxApi, type BundleFormat, type ExportOutcome, type ImportOutcome, type ImportPlan, type ImportStatus } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Notice, TableWrap, Toggle, type Tone } from "../ui";

const STATUS: Record<ImportStatus, { label: string; tone: Tone }> = {
  new: { label: "new", tone: "ok" },
  same: { label: "already here", tone: "neutral" },
  changed: { label: "differs from yours", tone: "warn" },
  invalid: { label: "invalid, skipped", tone: "bad" },
};

/** Settings > Backup and transfer: export profiles and settings to a file, import one back. */
export function TransferPanel({ onImported }: { onImported?: () => void }) {
  const [format, setFormat] = useState<BundleFormat>("json");
  const [withSettings, setWithSettings] = useState(true);
  const [exported, setExported] = useState<ExportOutcome | null>(null);
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [applySettings, setApplySettings] = useState(false);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function doExport() {
    setError(null);
    setCopied(false);
    try {
      setExported(await uxApi.exportBundle(format, withSettings, null));
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function copy() {
    if (!exported) return;
    try {
      await navigator.clipboard.writeText(exported.text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function pick(file: File | undefined) {
    setError(null);
    setPlan(null);
    setOutcome(null);
    if (!file) return;
    try {
      const t = await file.text();
      setText(t);
      setFileName(file.name);
      setPlan(await uxApi.previewImport(t));
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function doImport() {
    if (text == null) return;
    setBusy(true);
    setError(null);
    try {
      setOutcome(await uxApi.importBundle(text, { overwrite, settings: applySettings }));
      setPlan(null);
      onImported?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const changed = plan?.profiles.filter((p) => p.status === "changed").length ?? 0;

  return (
    <div className="stack">
      {error && <Notice tone="error">{error}</Notice>}
      <div className="form-2">
        <label>
          Export format
          <select value={format} onChange={(e) => setFormat(e.target.value as BundleFormat)}>
            <option value="json">JSON</option>
            <option value="toml">TOML</option>
          </select>
        </label>
        <Toggle label="Include settings" hint="The install id is never exported." checked={withSettings} onChange={(e) => setWithSettings(e.target.checked)} />
      </div>
      <div className="row">
        <Button icon="share" onClick={() => void doExport()}>Export profiles{withSettings ? " and settings" : ""}</Button>
      </div>
      {exported && (
        <Notice tone="success">
          Saved {exported.profiles} profile{exported.profiles === 1 ? "" : "s"} to <span className="mono">{exported.path}</span>.{" "}
          <Button size="sm" variant="ghost" icon={copied ? "check" : "copy"} onClick={() => void copy()}>{copied ? "Copied" : "Copy as text"}</Button>
        </Notice>
      )}

      <label className="btn file-button" style={{ alignSelf: "flex-start" }}>
        Import from a file
        <input type="file" accept=".json,.toml,application/json" onChange={(e) => void pick(e.target.files?.[0])} />
      </label>
      <span className="field-hint">An Anvil export, or a single profile .toml. Nothing changes until you press Import.</span>

      {plan && (
        <div className="stack">
          <p className="small muted">
            {fileName}{plan.anvil_version && `, made by Anvil ${plan.anvil_version}`}{plan.exported_at && ` on ${plan.exported_at.slice(0, 10)}`}.
          </p>
          <TableWrap>
            <table>
              <thead><tr><th>Profile</th><th>Engine</th><th>Status</th></tr></thead>
              <tbody>
                {plan.profiles.map((p) => (
                  <tr key={p.name}>
                    <td className="mono">{p.name}</td>
                    <td className="small">{p.engine}</td>
                    <td>
                      <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
                      {p.problems.length > 0 && <div className="small muted">{p.problems.join("; ")}</div>}
                      {((p.args?.length ?? 0) > 0 || (p.env?.length ?? 0) > 0) && (
                        <div className="small">
                          {p.runs_changed && <Badge tone="warn">Check before importing</Badge>}{" "}
                          {(p.args?.length ?? 0) > 0 && <>Extra arguments: <span className="mono">{p.args!.join(" ")}</span>. </>}
                          {(p.env?.length ?? 0) > 0 && <>Sets environment: <span className="mono">{p.env!.join(", ")}</span>.</>}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {changed > 0 && (
            <Toggle label={`Replace ${changed} profile${changed === 1 ? "" : "s"} that differ`} hint="Off keeps your versions." checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          )}
          {plan.has_settings && (
            <Toggle
              label="Also import settings"
              hint={plan.settings_changes.length ? `Changes: ${plan.settings_changes.join(", ")}. Sharing and the community server always stay as set on this PC.` : "Same as yours, nothing would change."}
              checked={applySettings}
              onChange={(e) => setApplySettings(e.target.checked)}
            />
          )}
          <div className="row">
            <Button variant="primary" icon="download" loading={busy} onClick={() => void doImport()}>Import</Button>
            <Button variant="ghost" onClick={() => { setPlan(null); setText(null); }}>Cancel</Button>
          </div>
        </div>
      )}

      {outcome && (
        <Notice tone="success">
          Imported. Added: {outcome.added.length ? outcome.added.join(", ") : "none"}. Replaced: {outcome.replaced.length ? outcome.replaced.join(", ") : "none"}.
          {outcome.skipped.length > 0 && ` Skipped: ${outcome.skipped.join(", ")}.`}
          {outcome.settings_applied && " Settings applied; reopen Settings to see them."}
        </Notice>
      )}
    </div>
  );
}
