// "What the engine applied": the settings a running server reports (llama.cpp /props, /slots and
// its load log, Ollama /api/ps, LM Studio /api/v1/models) next to the profile Anvil started it
// with, so Auto values show what the engine chose and a setting it ignored stands out. Open by
// default for experts, collapsed otherwise; the summary line marks mismatches either way.
import { msg, t } from "../../lib/i18n";
import { FromData } from "../../lib/fromData";
import { useEffect, useState } from "react";
import { effectiveApi, ENGINE_NAMES, type Applied, type AppliedStatus, type EngineRun } from "../../lib/api";
import { errorText, modelName } from "../../lib/format";
import { useExperience } from "../../lib/experience";
import { Badge, Button, type Tone } from "../ui";

const STATUS: Record<AppliedStatus, { label: string; tone: Tone }> = {
  applied: { label: msg("match"), tone: "ok" },
  differs: { label: msg("mismatch"), tone: "warn" },
  unknown: { label: msg("not reported"), tone: "neutral" },
  not_applied: { label: msg("not applied"), tone: "neutral" },
};

export default function AppliedSettings({ run }: { run: EngineRun }) {
  const { isExpert } = useExperience();
  const [open, setOpen] = useState(isExpert);
  const [data, setData] = useState<Applied | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A level chosen later (settings answer after the first frame) opens or closes it too.
  useEffect(() => setOpen(isExpert), [isExpert]);
  const managed = run.state !== "external";
  const model = run.loaded_models[0] ?? null;

  const [reloading, setReloading] = useState(false);
  const [reloaded, setReloaded] = useState<{ ok: boolean; text: string } | null>(null);

  // LM Studio: unload the model and load it again with the run's profile.
  async function reload() {
    setReloading(true);
    setReloaded(null);
    try {
      const s = await effectiveApi.reload({ key: run.key, profile: null });
      setReloaded({ ok: true, text: s.note ?? t("Loaded again with the profile.") });
      await read();
    } catch (e) {
      setReloaded({ ok: false, text: errorText(e) });
    } finally {
      setReloading(false);
    }
  }

  async function read() {
    setBusy(true);
    try {
      setData(await effectiveApi.read({ engine: run.engine, base_url: run.base_url, key: managed ? run.key : null, model }));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  // Read once per server and again when it restarts or loads another model; the panel's own
  // 5 second refresh does not re-read the engine.
  const loaded = run.loaded_models.join("\n");
  useEffect(() => {
    void read();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.key, run.base_url, run.pid, run.started_at, loaded]);

  const rows = data?.rows ?? [];
  const differs = rows.filter((r) => r.status === "differs").length;
  const withProfile = !!data?.profile;
  const vision = rows.some((r) => r.setting === "Vision" && r.actual === "on");
  const engine = ENGINE_NAMES[run.engine];

  return (
    <details className="applied-settings" open={open} onToggle={(ev) => setOpen((ev.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        {t("What the engine applied")}{" "}
        {differs > 0 ? (
          <Badge tone="warn">{differs === 1 ? t("1 mismatch") : t("{differs} mismatches", { differs })}</Badge>
        ) : withProfile && rows.some((r) => r.status === "applied") ? (
          <Badge tone="ok">{t("matches the profile")}</Badge>
        ) : null}
        {vision && <> <Badge tone="accent">{t("vision on")}</Badge></>}
      </summary>
      {open && (
        <div className="stack" style={{ gap: 8 }}>
          {error && <p className="small muted">{t("Could not read the settings from {engine}: {error}", { engine, error })}</p>}
          {!data && !error && <p className="small subtle">{t("Reading what {engine} applied...", { engine })}</p>}
          {data?.summary && <p className="small" role="note">{data.summary}</p>}
          {data && rows.length === 0 && (
            <p className="small muted">{t("{engine} did not report its settings", { engine })}{model ? t(" for {model}", { model: modelName(model) }) : ""}.</p>
          )}
          {rows.length > 0 && (
            <table aria-label={t("settings applied by {key}", { key: run.key })}>
              <thead>
                <tr>
                  <th>{t("Setting")}</th>
                  {withProfile && <th>{t("Profile")}</th>}
                  <th>{engine}</th>
                  <th>{t("Status")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.setting} data-status={r.status}>
                    <td><FromData text={r.setting} /></td>
                    {withProfile && <td className="mono">{r.asked ?? ""}</td>}
                    <td>
                      <span className="mono">{r.actual ?? t("not reported")}</span>
                      {r.note && <div className="small muted"><FromData text={r.note} /></div>}
                    </td>
                    <td><Badge tone={STATUS[r.status].tone}>{t(STATUS[r.status].label)}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data && data.not_applied.length > 0 && (
            <p className="small muted">{t("Not applied by {engine}: {not_applied}.", { engine, not_applied: data.not_applied.join("; ") })}</p>
          )}
          {reloaded && <p className={`small${reloaded.ok ? "" : " muted"}`} role="status">{reloaded.ok ? reloaded.text : t("Reload failed: {reloaded}", { reloaded: reloaded.text })}</p>}
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            {data && data.sources.length > 0 && <span className="small subtle">{t("Read from {sources}.", { sources: data.sources.join(", ") })}</span>}
            {!withProfile && data && <span className="small subtle">{t("Started outside Anvil, so there is no profile to compare with.")}</span>}
            <span className="spacer" />
            {run.engine === "lmstudio" && managed && withProfile && differs > 0 && (
              <Button size="sm" icon="refresh" onClick={() => void reload()} loading={reloading} disabled={reloading || busy}>
                {t("Reload with this profile")}
              </Button>
            )}
            <Button size="sm" variant="ghost" icon="refresh" onClick={() => void read()} loading={busy} disabled={busy || reloading}>
              {t("Read again")}
            </Button>
          </div>
        </div>
      )}
    </details>
  );
}
