import { t } from "../../lib/i18n";
import { useState } from "react";
import { ENGINE_NAMES, engineMoreApi, type CatalogEntry, type EngineKind, type EngineVersion, type UpdateCheck } from "../../lib/api";
import { errorText } from "../../lib/format";
import { isOutdated, UPDATABLE, VERSIONED, type EngineUpdatesState } from "../../lib/engineUpdates";
import { Button, Modal, Notice } from "../ui";
import { SetupPlan, shellPreview, type Platform } from "./EngineChooser";
import type { RunningRow } from "./running";

function LocalCopies({ check }: { check: UpdateCheck }) {
  const [list, setList] = useState<EngineVersion[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function inspect() {
    setBusy(true);
    setList(null);
    setError("");
    try {
      const result = await engineMoreApi.versions(check.kind, false);
      if (result.kind !== check.kind) throw new Error(t("The inventory belongs to a different engine."));
      setList(result.versions.filter(row => row.kind === check.kind));
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  const known = (v: EngineVersion) => v.version.trim() && v.version !== "unknown";
  const active = list?.filter(v => v.in_use) ?? [];
  const current = active.length === 1 && known(active[0]) ? active[0].version : null;
  const others = new Map(list?.filter(v => !v.in_use && known(v) && v.version !== current).map(v => [v.version, v]));
  const unknown = list?.filter(v => !known(v)).length ?? 0;
  return (
    <>
      <Button size="sm" icon="layers" disabled={busy} aria-label={t("Check local copies of {kind}", { kind: ENGINE_NAMES[check.kind] })} onClick={() => void inspect()}>
        {busy ? t("Checking files…") : t("Check local copies")}
      </Button>
      {error && <p role="alert">{t("Could not check installed copies. {error}", { error })}</p>}
      {list && <div className="small">
        <strong>{t("Default on disk · {current}", { current: current ?? t("Unknown") })}</strong>
        {current && check.installed && current !== check.installed && <p>{t("The last version check reported {installed}. Check which version will launch before updating.", { installed: check.installed })}</p>}
        {!current ? <p>{t("Could not verify an active version to switch back to.")}</p> : others.size ? (
          <>
            <p>{others.size === 1 ? t("1 other version on disk. Keep a known working copy before updating.") : t("{size} other versions on disk. Keep a known working copy before updating.", { size: others.size })}</p>
            <ul>{[...others.values()].map(v => <li key={v.version}>{v.version} · {v.managed ? t("Anvil-managed") : t("External")}</li>)}</ul>
          </>
        ) : <p>{t("No other confirmed version on disk.")}</p>}
        {unknown > 0 && <p>{unknown === 1 ? t("1 unlabelled copy. No executable was run to check.") : t("{unknown} unlabelled copies. No executable was run to check.", { unknown })}</p>}
        <p>{t("To switch back, choose a local build in Versions and restart the engine when ready. The inventory does not test that a build runs.")}</p>
      </div>}
    </>
  );
}

function ineligible(check: UpdateCheck, entry: CatalogEntry | undefined, os: Platform | null) {
  if (check.held) return t("Older version held by choice. Switch in Versions if you want to change it.");
  if (!isOutdated(check) || !check.latest) return t("No confirmed update.");
  if (!UPDATABLE.includes(check.kind)) return t("Update through the engine's official installer.");
  if (!entry || entry.plan.kind !== check.kind) return t("Installation plan unavailable.");
  if (!os || (entry.info.platforms.length && !entry.info.platforms.includes(os))) return t("Cannot confirm support on this operating system.");
  if (entry.plan.command?.length && !shellPreview(entry.plan.command, os)) return t("Cannot safely preview this installer command.");
  if (!entry.plan.managed && !entry.plan.release && !entry.plan.command?.length) return t("No automatic update command is available.");
  return "";
}

export function UpdateReview({ updates, catalog, catalogState, os, rows, selected, installing, onInstall, onClose }: {
  updates: EngineUpdatesState;
  catalog: CatalogEntry[];
  catalogState: "refreshing" | "failed" | "ready";
  os: Platform | null;
  rows: RunningRow[];
  selected: EngineKind[];
  installing: Partial<Record<EngineKind, string>>;
  onInstall: (kinds: EngineKind[]) => void;
  onClose: () => void;
}) {
  const entries = (updates.checks ?? []).filter(c => c.state === "update_available" || c.held ||
      (VERSIONED.includes(c.kind) && (c.installed || catalog.find(e => e.info.kind === c.kind)?.installation.installed)))
    .map(check => {
      const entry = catalog.find(c => c.info.kind === check.kind);
      const blocked = installing[check.kind] !== undefined ? t("An installation is in progress.") : ineligible(check, entry, os);
      // Selection belongs to the exact information the user reviewed. A new command or version
      // must not silently become selected during a concurrent refresh.
      const key = JSON.stringify([check.kind, check.installed, check.latest, entry?.plan, blocked, os]);
      return { check, entry, blocked, key };
    });
  const [picks, setPicks] = useState(() => entries.filter(e => !e.blocked && selected.includes(e.check.kind)).map(e => e.key));
  const ready = entries.filter(e => !e.blocked && picks.includes(e.key)).map(e => e.check.kind);
  const disabled = !ready.length || updates.checking || !!updates.error || catalogState !== "ready";
  return (
    <Modal title={t("Review updates")} className="engine-tools" width={820} onClose={onClose} footer={
      <>
        <Button onClick={onClose}>{t("Cancel")}</Button>
        <Button variant="primary" disabled={disabled} onClick={() => { if (!disabled) onInstall(ready); }}>
          {t("Install")}{" "}{ready.length === 1 ? t("1 update") : t("{ready} updates", { ready: ready.length })}
        </Button>
      </>
    }>
      <div className="stack">
        <p>{t("Check local copies and review the official installer for each selected engine. Installers use the latest matching release at install time. No update starts until you confirm.")}</p>
        {updates.checking && <p role="status">{t("Checking for updates…")}</p>}
        {updates.error && <Notice tone="warn">{t("The last update check failed. Check again in Engine versions before installing.")}</Notice>}
        {catalogState === "refreshing" && <p role="status">{t("Refreshing installer plans…")}</p>}
        {catalogState === "failed" && <Notice tone="warn">{t("Installer plans could not refresh. Close this review and press Refresh before installing.")}</Notice>}
        {!updates.checks && !updates.checking && !updates.error && <p>{t("Updates have not been checked yet. Choose Check for updates in Engine versions.")}</p>}
        {updates.checks && !entries.length && !updates.checking && !updates.error && <p>{t("No updates or installed versions to review.")}</p>}
        {entries.map(({ check, entry, blocked, key }) => {
          const name = ENGINE_NAMES[check.kind];
          const running = rows.filter(row => row.kind === check.kind);
          const checked = ready.includes(check.kind);
          return (
            <section className="engine-check" key={key} aria-label={name}>
              <div className="row">
                <label className="row">
                  <input type="checkbox" aria-label={t("Update {name}", { name })} disabled={!!blocked} checked={checked}
                    onChange={() => setPicks(checked ? picks.filter(p => p !== key) : [...picks, key])} />
                  <strong>{name}</strong>
                </label>
                <span className="small">{check.installed ?? t("Unknown")}{check.latest && check.latest !== check.installed ? ` → ${check.latest}` : ""}</span>
              </div>
              {blocked && <p className="small muted">{blocked}</p>}
              {!!running.length && <p className="small">
                {running.length === 1 ? t("1 running server. Finish active work first. Restart to use the selected build.") : t("{running} running servers. Finish active work first. Restart to use the selected build.", { running: running.length })}
              </p>}
              {VERSIONED.includes(check.kind) ? <LocalCopies check={check} /> : <p className="small subtle">{t("Anvil cannot switch versions for this engine.")}</p>}
              {checked && entry && <SetupPlan entry={entry} os={os} />}
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
