// "What the engine applied": the settings a running server reports (llama.cpp /props, /slots and
// its load log, Ollama /api/ps, LM Studio /api/v1/models) next to the profile Anvil started it
// with, so Auto values show what the engine chose and a setting it ignored stands out. Open by
// default for experts, collapsed otherwise; the summary line marks mismatches either way.
import { useEffect, useState } from "react";
import { effectiveApi, ENGINE_NAMES, type Applied, type AppliedStatus, type EngineRun } from "../../lib/api";
import { errorText, modelName } from "../../lib/format";
import { useExperience } from "../../lib/experience";
import { Badge, Button, type Tone } from "../ui";

const STATUS: Record<AppliedStatus, { label: string; tone: Tone }> = {
  applied: { label: "match", tone: "ok" },
  differs: { label: "mismatch", tone: "warn" },
  unknown: { label: "not reported", tone: "neutral" },
  not_applied: { label: "not applied", tone: "neutral" },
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
      setReloaded({ ok: true, text: s.note ?? "Loaded again with the profile." });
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
        What the engine applied{" "}
        {differs > 0 ? (
          <Badge tone="warn">{differs === 1 ? "1 mismatch" : `${differs} mismatches`}</Badge>
        ) : withProfile && rows.some((r) => r.status === "applied") ? (
          <Badge tone="ok">matches the profile</Badge>
        ) : null}
        {vision && <> <Badge tone="accent">vision on</Badge></>}
      </summary>
      {open && (
        <div className="stack" style={{ gap: 8 }}>
          {error && <p className="small muted">Could not read the settings from {engine}: {error}</p>}
          {!data && !error && <p className="small subtle">Reading what {engine} applied...</p>}
          {data?.summary && <p className="small" role="note">{data.summary}</p>}
          {data && rows.length === 0 && (
            <p className="small muted">{engine} did not report its settings{model ? ` for ${modelName(model)}` : ""}.</p>
          )}
          {rows.length > 0 && (
            <table aria-label={`settings applied by ${run.key}`}>
              <thead>
                <tr>
                  <th>Setting</th>
                  {withProfile && <th>Profile</th>}
                  <th>{engine}</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.setting} data-status={r.status}>
                    <td>{r.setting}</td>
                    {withProfile && <td className="mono">{r.asked ?? ""}</td>}
                    <td>
                      <span className="mono">{r.actual ?? "not reported"}</span>
                      {r.note && <div className="small muted">{r.note}</div>}
                    </td>
                    <td><Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data && data.not_applied.length > 0 && (
            <p className="small muted">Not applied by {engine}: {data.not_applied.join("; ")}.</p>
          )}
          {reloaded && <p className={`small${reloaded.ok ? "" : " muted"}`} role="status">{reloaded.ok ? reloaded.text : `Reload failed: ${reloaded.text}`}</p>}
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            {data && data.sources.length > 0 && <span className="small subtle">Read from {data.sources.join(", ")}.</span>}
            {!withProfile && data && <span className="small subtle">Started outside Anvil, so there is no profile to compare with.</span>}
            <span className="spacer" />
            {run.engine === "lmstudio" && managed && withProfile && differs > 0 && (
              <Button size="sm" icon="refresh" onClick={() => void reload()} loading={reloading} disabled={reloading || busy}>
                Reload with this profile
              </Button>
            )}
            <Button size="sm" variant="ghost" icon="refresh" onClick={() => void read()} loading={busy} disabled={busy || reloading}>
              Read again
            </Button>
          </div>
        </div>
      )}
    </details>
  );
}
