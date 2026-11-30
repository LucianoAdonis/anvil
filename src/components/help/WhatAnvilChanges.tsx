import { useEffect, useState } from "react";
import { uxApi, type Footprint, type HomeSource } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { NETWORK_CALLS, NO_TELEMETRY, OUTSIDE_WRITES } from "../../lib/privacy";
import { Badge, Button, Notice, TableWrap } from "../ui";

const SOURCE_TEXT: Record<HomeSource, string> = {
  default: "the default location",
  env: "set by the ANVIL_HOME environment variable",
  portable: "portable mode: a portable.flag file sits next to the Anvil program",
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
          {open ? "Hide what Anvil changes on your PC" : "What Anvil changes on your PC"}
        </Button>
      </div>
      {open && (
        <>
          <Notice tone="success">{NO_TELEMETRY}</Notice>
          {error && <Notice tone="error">{error}</Notice>}
          <h3 className="fieldset-title">Files Anvil writes</h3>
          {fp ? (
            <>
              <p className="small muted">
                Everything below lives in <span className="mono">{fp.home}</span> ({SOURCE_TEXT[fp.source]}), {bytes(fp.total_bytes)} in total.
              </p>
              <TableWrap>
                <table>
                  <thead>
                    <tr><th>Path</th><th>What it is</th><th className="num">Size</th></tr>
                  </thead>
                  <tbody>
                    {fp.entries.map((e) => (
                      <tr key={e.name}>
                        <td className="mono">{e.name}</td>
                        <td className="small">{e.purpose} {e.user_data && <Badge tone="accent">your data</Badge>}</td>
                        <td className="num small">{e.exists ? bytes(e.bytes) : "none yet"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </>
          ) : (
            !error && <p className="small muted">Measuring...</p>
          )}

          <h3 className="fieldset-title">Outside that folder, only when you ask</h3>
          <ul className="plain-list small">
            {OUTSIDE_WRITES.map((w) => (
              <li key={w.what}><strong>{w.what}.</strong> {w.when}</li>
            ))}
          </ul>

          <h3 className="fieldset-title">Network</h3>
          <TableWrap>
            <table>
              <thead>
                <tr><th>Where</th><th>When</th><th>What is sent</th></tr>
              </thead>
              <tbody>
                {NETWORK_CALLS.map((n) => (
                  <tr key={n.host}>
                    <td className="small"><strong>{n.host}</strong></td>
                    <td className="small">{n.when}</td>
                    <td className="small">{n.sends}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>

          <h3 className="fieldset-title">Remove Anvil completely</h3>
          <ol className="plain-list numbered small">
            <li>Stop any engine Anvil started (Engines page), then quit Anvil.</li>
            <li>Uninstall it: Windows Settings, Apps, Anvil (or drag it out of Applications on macOS).</li>
            <li>Delete the folder above{fp ? <> (<span className="mono">{fp.home}</span>)</> : ""}. Move models/ elsewhere first if you want to keep them.</li>
            <li>Optional: uninstall engines you installed through Anvil with winget or Homebrew, and delete any .anvil-backup files Integrations left next to tool configs.</li>
          </ol>
        </>
      )}
    </div>
  );
}
