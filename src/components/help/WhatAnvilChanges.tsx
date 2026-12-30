import { useEffect, useState } from "react";
import { uxApi, type Footprint, type HomeSource } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { NETWORK_CALLS, NO_TELEMETRY, OUTSIDE_WRITES } from "../../lib/privacy";
import { Badge, Button, Notice, TableWrap } from "../ui";
import { msg, rich, t } from "../../lib/i18n";

const SOURCE_TEXT: Record<HomeSource, string> = {
  default: msg("the default location"),
  env: msg("set by the ANVIL_HOME environment variable"),
  portable: msg("portable mode: a portable.flag file sits next to the Anvil program"),
};

/** Settings > About: every folder Anvil writes, every network call, and how to remove it all. */
export function WhatAnvilChanges() {
  const [fp, setFp] = useState<Footprint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open || fp) return;
    uxApi.footprint().then(setFp).catch((e) => setError(errorText(e)));
  }, [open, fp]);

  return (
    <div className="stack what-changes">
      <div className="row">
        <Button icon={open ? "x" : "folder"} onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? t("Hide what Anvil changes on your PC") : t("What Anvil changes on your PC")}
        </Button>
      </div>
      {open && (
        <>
          <Notice tone="success">{t(NO_TELEMETRY)}</Notice>
          {error && <Notice tone="error">{error}</Notice>}
          <h3 className="fieldset-title">{t("Files Anvil writes")}</h3>
          {fp ? (
            <>
              <p className="small muted">
                {rich("Everything below lives in {home} ({source_text}), {total_bytes} in total.", { home: <span className="mono">{fp.home}</span>, source_text: t(SOURCE_TEXT[fp.source]), total_bytes: bytes(fp.total_bytes) })}
              </p>
              <TableWrap>
                <table>
                  <thead>
                    <tr><th>{t("Path")}</th><th>{t("What it is")}</th><th className="num">{t("Size")}</th></tr>
                  </thead>
                  <tbody>
                    {fp.entries.map((e) => (
                      <tr key={e.name}>
                        <td className="mono">{e.name}</td>
                        <td className="small">{e.purpose} {e.user_data && <Badge tone="accent">{t("your data")}</Badge>}</td>
                        <td className="num small">{e.exists ? bytes(e.bytes) : t("none yet")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </>
          ) : (
            !error && <p className="small muted">{t("Measuring...")}</p>
          )}

          <h3 className="fieldset-title">{t("Files and settings outside that folder")}</h3>
          <ul className="plain-list small">
            {OUTSIDE_WRITES.map((w) => (
              <li key={w.what}><strong>{t(w.what)}.</strong> {t(w.when)}</li>
            ))}
          </ul>

          <h3 className="fieldset-title">{t("Network")}</h3>
          <TableWrap>
            <table>
              <thead>
                <tr><th>{t("Where")}</th><th>{t("When")}</th><th>{t("What is sent")}</th></tr>
              </thead>
              <tbody>
                {NETWORK_CALLS.map((n) => (
                  <tr key={n.host}>
                    <td className="small"><strong>{t(n.host)}</strong></td>
                    <td className="small">{t(n.when)}</td>
                    <td className="small">{t(n.sends)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>

          <h3 className="fieldset-title">{t("Remove Anvil completely")}</h3>
          <ol className="plain-list numbered small">
            <li>{t("Stop any engine Anvil started (Engines page), then quit Anvil.")}</li>
            <li>{t("Uninstall it: Windows Settings, Apps, Anvil (or drag it out of Applications on macOS).")}</li>
            <li>{t("Delete the folder above")}{fp ? <> (<span className="mono">{fp.home}</span>)</> : ""}{t(". Move models/ elsewhere first if you want to keep them.")}</li>
            <li>{t("Optional: uninstall engines you installed through Anvil with winget or Homebrew, and delete any .anvil-backup files Integrations left next to tool configs.")}</li>
          </ol>
        </>
      )}
    </div>
  );
}
