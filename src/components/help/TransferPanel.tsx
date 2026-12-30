import { useState } from "react";
import { uxApi, type BundleFormat, type ExportOutcome, type ImportOutcome, type ImportPlan, type ImportStatus } from "../../lib/api";
import { errorText, date } from "../../lib/format";
import { Badge, Button, Notice, TableWrap, Toggle, type Tone } from "../ui";
import { msg, rich, t } from "../../lib/i18n";

const STATUS: Record<ImportStatus, { label: string; tone: Tone }> = {
  new: { label: msg("new"), tone: "ok" },
  same: { label: msg("already here"), tone: "neutral" },
  changed: { label: msg("differs from yours"), tone: "warn" },
  invalid: { label: msg("invalid, skipped"), tone: "bad" },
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
      const item = await file.text();
      setText(item);
      setFileName(file.name);
      setPlan(await uxApi.previewImport(item));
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
          {t("Export format")}
          <select value={format} onChange={(e) => setFormat(e.target.value as BundleFormat)}>
            <option value="json">JSON</option>
            <option value="toml">TOML</option>
          </select>
        </label>
        <Toggle label={t("Include settings")} hint={t("The install id is never exported.")} checked={withSettings} onChange={(e) => setWithSettings(e.target.checked)} />
      </div>
      <div className="row">
        <Button icon="share" onClick={() => void doExport()}>{withSettings ? t("Export profiles and settings") : t("Export profiles")}</Button>
      </div>
      {exported && (
        <Notice tone="success">
          {exported.profiles === 1 ? rich("Saved {profiles} profile to {path}.", { profiles: exported.profiles, path: <span className="mono">{exported.path}</span> }) : rich("Saved {profiles} profiles to {path}.", { profiles: exported.profiles, path: <span className="mono">{exported.path}</span> })}{" "}
          <Button size="sm" variant="ghost" icon={copied ? "check" : "copy"} onClick={() => void copy()}>{copied ? t("Copied") : t("Copy as text")}</Button>
        </Notice>
      )}

      <label className="btn file-button" style={{ alignSelf: "flex-start" }}>
        {t("Import from a file")}
        <input type="file" accept=".json,.toml,application/json" onChange={(e) => void pick(e.target.files?.[0])} />
      </label>
      <span className="field-hint">{t("An Anvil export, or a single profile .toml. Nothing changes until you press Import.")}</span>

      {plan && (
        <div className="stack">
          <p className="small muted">
            {plan.anvil_version ? plan.exported_at ? t("{fileName}, made by Anvil {anvil_version} on {exported_at}.", { fileName, anvil_version: plan.anvil_version, exported_at: date(plan.exported_at) }) : t("{fileName}, made by Anvil {anvil_version}.", { fileName, anvil_version: plan.anvil_version }) : plan.exported_at ? t("{fileName} on {exported_at}.", { fileName, exported_at: date(plan.exported_at) }) : `${fileName}.`}
          </p>
          <TableWrap>
            <table>
              <thead><tr><th>{t("Profile")}</th><th>{t("Engine")}</th><th>{t("Status")}</th></tr></thead>
              <tbody>
                {plan.profiles.map((p) => (
                  <tr key={p.name}>
                    <td className="mono">{p.name}</td>
                    <td className="small">{p.engine}</td>
                    <td>
                      <Badge tone={STATUS[p.status].tone}>{t(STATUS[p.status].label)}</Badge>
                      {p.problems.length > 0 && <div className="small muted">{p.problems.join("; ")}</div>}
                      {((p.args?.length ?? 0) > 0 || (p.env?.length ?? 0) > 0) && (
                        <div className="small">
                          {p.runs_changed && <Badge tone="warn">{t("Check before importing")}</Badge>}{" "}
                          {(p.args?.length ?? 0) > 0 && <>{rich("Extra arguments: {args}.", { args: <span className="mono">{p.args!.join(" ")}</span> })}{" "}</>}
                          {(p.env?.length ?? 0) > 0 && <>{rich("Sets environment: {env}.", { env: <span className="mono">{p.env!.join(", ")}</span> })}</>}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {changed > 0 && (
            <Toggle label={changed === 1 ? t("Replace {changed} profile that differ", { changed }) : t("Replace {changed} profiles that differ", { changed })} hint={t("Off keeps your versions.")} checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          )}
          {plan.has_settings && (
            <Toggle
              label={t("Also import settings")}
              hint={plan.settings_changes.length ? t("Changes: {settings_changes}. Sharing and the community server always stay as set on this PC.", { settings_changes: plan.settings_changes.join(", ") }) : t("Same as yours, nothing would change.")}
              checked={applySettings}
              onChange={(e) => setApplySettings(e.target.checked)}
            />
          )}
          <div className="row">
            <Button variant="primary" icon="download" loading={busy} onClick={() => void doImport()}>{t("Import")}</Button>
            <Button variant="ghost" onClick={() => { setPlan(null); setText(null); }}>{t("Cancel")}</Button>
          </div>
        </div>
      )}

      {outcome && (
        <Notice tone="success">
          {outcome.skipped.length > 0 ? outcome.settings_applied ? t("Imported. Added: {added}. Replaced: {replaced}. Skipped: {skipped}. Settings applied; reopen Settings to see them.", { added: outcome.added.length ? outcome.added.join(", ") : t("none"), replaced: outcome.replaced.length ? outcome.replaced.join(", ") : t("none"), skipped: outcome.skipped.join(", ") }) : t("Imported. Added: {added}. Replaced: {replaced}. Skipped: {skipped}.", { added: outcome.added.length ? outcome.added.join(", ") : t("none"), replaced: outcome.replaced.length ? outcome.replaced.join(", ") : t("none"), skipped: outcome.skipped.join(", ") }) : outcome.settings_applied ? t("Imported. Added: {added}. Replaced: {replaced}. Settings applied; reopen Settings to see them.", { added: outcome.added.length ? outcome.added.join(", ") : t("none"), replaced: outcome.replaced.length ? outcome.replaced.join(", ") : t("none") }) : t("Imported. Added: {added}. Replaced: {replaced}.", { added: outcome.added.length ? outcome.added.join(", ") : t("none"), replaced: outcome.replaced.length ? outcome.replaced.join(", ") : t("none") })}
        </Notice>
      )}
    </div>
  );
}
