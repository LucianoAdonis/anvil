import { FromData } from "../../lib/fromData";
import { useCallback, useEffect, useState } from "react";
import { api, preflightApi, ENGINE_NAMES, type EngineKind, type Preflight as PreflightData, type PreflightFinding } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Card, CardHeader } from "../ui";
import { HelpTip } from "../help/HelpTip";
import { useDownloads } from "../help/firstSteps";
import { downloadsNote, preflightSummary, preflightView } from "./preflightLogic";
import { msg, t } from "../../lib/i18n";

const KIND_LABEL: Record<PreflightFinding["kind"], string> = {
  game: msg("Game"),
  llm_server: msg("Model server"),
  browser: msg("Browser"),
  creative: msg("Creative app"),
  capture: msg("Capture or overlay"),
  launcher: msg("Launcher or chat app"),
  other: msg("App"),
};

function gb(bytes: number): string {
  return `${(bytes / 1073741824).toFixed(1)} GiB`;
}

/** Lists running programs that would skew a benchmark. Anvil never closes anything itself.
 *
 * The scan runs when the page opens and on "Check again", never because the engine changed:
 * `tested` (the selected engine and every engine with a queued run) only decides which model
 * servers are set aside as "being tested". The list is folded to one line unless something
 * would likely change the results. */
export default function Preflight({ tested }: { tested: EngineKind[] }) {
  const [data, setData] = useState<PreflightData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<boolean | null>(null);
  const downloads = useDownloads();
  const [pauseDl, setPauseDl] = useState(true);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => api.settingsGet())
      .then((s) => { if (live) setPauseDl(s?.downloads?.pause_during_bench ?? true); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  const dlNote = downloadsNote(downloads, pauseDl);

  const run = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setData(await preflightApi.check(null));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run();
  }, [run]);

  const view = data ? preflightView(data, tested) : null;
  // Open by default only when something would likely change the results.
  const expanded = open ?? (view ? view.high > 0 : false);
  const testedNames = [...new Set(tested)].map((k) => ENGINE_NAMES[k] ?? k);

  return (
    <Card className="preflight" aria-label={t("Before you run")}>
      <CardHeader
        level={2}
        title={<>{t("Before you run")}{" "}<HelpTip title={t("Before you run")}>{t("Games, browsers with many tabs and other model servers hold GPU memory and GPU time. Close what this list flags for numbers you can compare. The engines you are about to test are set aside, so changing the engine or queueing runs never needs a new scan.")}</HelpTip></>}
        actions={
          <>
            {view && view.findings.length > 0 && (
              <Button size="sm" variant="ghost" icon={expanded ? "chevronDown" : "chevronRight"} onClick={() => setOpen(!expanded)} aria-expanded={expanded}>
                {expanded ? t("Hide list") : t("Show {n}", { n: view.findings.length })}
              </Button>
            )}
            <Button size="sm" icon="refresh" onClick={() => void run()} loading={busy}>
              {t("Check again")}
            </Button>
          </>
        }
      />
      {error && <p className="muted">{error}</p>}
      {dlNote && (
        <p className="preflight-summary">
          <Badge tone={dlNote.tone === "warn" ? "warn" : "neutral"} dot>{t("Downloads")}</Badge> <span>{dlNote.text}</span>
        </p>
      )}
      {view && (
        <>
          <p className="preflight-summary">
            <Badge tone={view.tone} dot>{view.label}</Badge> <span>{preflightSummary(view)}</span>
          </p>
          {expanded && view.findings.length > 0 && (
            <>
              <ul className="preflight-list">
                {view.findings.map((f) => (
                  <li key={f.pid + f.name}>
                    <div className="preflight-item-head">
                      <strong>{f.name}</strong> <Badge tone={f.impact === "high" ? "bad" : "warn"}>{t(KIND_LABEL[f.kind])}</Badge>
                      <span className="muted num small">
                        {f.vram_bytes != null && f.vram_bytes > 0 ? `${gb(f.vram_bytes)} VRAM, ${Math.round(f.cpu_pct)}% CPU, ${gb(f.ram_bytes)} RAM` : `${Math.round(f.cpu_pct)}% CPU, ${gb(f.ram_bytes)} RAM`}
                      </span>
                    </div>
                    <div className="muted small"><FromData text={f.reason} /></div>
                  </li>
                ))}
              </ul>
              <p className="small muted">{t("Anvil only reports these. Close them yourself if you want a clean test.")}</p>
            </>
          )}
          {view.tested.length > 0 && (
            <p className="small subtle">
              {testedNames.length === 1 ? t("Set aside as the engine being tested ({testedNames}): {tested}.", { testedNames: testedNames.join(", "), tested: view.tested.map((f) => f.name).join(", ") }) : t("Set aside as the engines being tested ({testedNames}): {tested}.", { testedNames: testedNames.join(", "), tested: view.tested.map((f) => f.name).join(", ") })}
            </p>
          )}
        </>
      )}
    </Card>
  );
}
