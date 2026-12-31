import { msg, t } from "../../lib/i18n";
import { useEffect } from "react";
import type { EngineKind, UpdateCheck, UpdateState } from "../../lib/api";
import { checkEngineUpdates, checkEngineUpdatesOnOpen, isOutdated, UPDATABLE, useEngineUpdates, VERSIONED } from "../../lib/engineUpdates";
import EngineIcon from "../EngineIcon";
import { engineMeta } from "../engineMeta";
import { Badge, Button, Notice, Section, TableWrap, type Tone } from "../ui";

const LABEL: Record<UpdateState, [Tone, string]> = {
  up_to_date: ["ok", msg("Up to date")],
  update_available: ["warn", msg("Update available")],
  newer: ["neutral", msg("Newer than the latest release")],
  not_installed: ["neutral", msg("Not installed")],
  unknown: ["neutral", msg("Unknown")],
};

function label(c: UpdateCheck): [Tone, string] {
  return c.state === "update_available" && c.held ? ["neutral", msg("Older version in use, newer one kept")] : LABEL[c.state];
}

// Installed versus latest version of each engine, from the shared check (src/lib/engineUpdates.ts).
export default function EngineUpdates({ onUpdate, onVersions, busy }: {
  onUpdate?: (kind: EngineKind) => void;
  onVersions?: (kind: EngineKind) => void;
  /** Installs under way: their Update buttons wait. */
  busy?: (kind: EngineKind) => boolean;
}) {
  const { checks, error, checking } = useEngineUpdates();

  useEffect(checkEngineUpdatesOnOpen, []);

  return (
    <Section
      title={t("Engine versions")}
      hint={t("Checked against each project's official releases")}
      actions={
        <Button size="sm" icon="refresh" onClick={() => void checkEngineUpdates(true)} disabled={checking}>
          {checking ? t("Checking...") : t("Check for updates")}
        </Button>
      }
    >
      <div className="engine-updates">
        {error && <Notice tone="error">{error}</Notice>}
        {checks && (
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>{t("Engine")}</th>
                  <th>{t("Installed")}</th>
                  <th>{t("Latest")}</th>
                  <th>{t("Status")}</th>
                  <th><span className="sr-only">{t("Action")}</span></th>
                </tr>
              </thead>
              <tbody>
                {checks.map((c) => {
                  const [tone, text] = label(c);
                  const canUpdate = isOutdated(c) && UPDATABLE.includes(c.kind) && onUpdate;
                  return (
                    <tr key={c.kind}>
                      <td>
                        <div className="cell-flex">
                          <EngineIcon {...engineMeta(c.kind)} size={24} />
                          <span className="cell-main">{c.name}</span>
                        </div>
                      </td>
                      <td className="mono">{c.installed ?? (c.state === "not_installed" ? t("none") : t("unknown"))}{c.running && <>{" "}{t("(running)")}</>}</td>
                      <td className="mono" title={c.source}>
                        {c.latest ?? t("unknown")}
                      </td>
                      <td>
                        <Badge tone={tone} dot={tone !== "neutral"}>{t(text)}</Badge>
                        {c.latest === null && <span className="small subtle"> {c.source}</span>}
                      </td>
                      <td className="actions">
                        <div className="row" style={{ gap: 12 }}>
                          {canUpdate ? (
                            <Button size="sm" variant="primary" icon="download" disabled={busy?.(c.kind)} onClick={() => onUpdate(c.kind)}>{t("Install {latest}", { latest: c.latest! })}</Button>
                          ) : (
                            (isOutdated(c) || c.state === "unknown") && (
                              <a href={c.release_url} target="_blank" rel="noreferrer">
                                {t("Release page")}
                              </a>
                            )
                          )}
                          {onVersions && VERSIONED.includes(c.kind) && (
                            <Button size="sm" icon="layers" aria-label={t("{name} versions", { name: c.name })} onClick={() => onVersions(c.kind)}>{t("Versions")}</Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
    </Section>
  );
}
