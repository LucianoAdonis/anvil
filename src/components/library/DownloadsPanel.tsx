import { msg, t } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { api, type DownloadItem, type DownloadState } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { Badge, Button, Card, CardHeader, Icon, Notice, ProgressBar, type Tone } from "../ui";
import RunModelButton from "../engines/RunModelButton";

const LABEL: Record<DownloadState, string> = {
  queued: msg("queued"), running: msg("running"), paused: msg("paused"), done: msg("done"), failed: msg("failed"), cancelled: msg("cancelled"),
};
const TONE: Record<DownloadState, Tone> = {
  queued: "neutral",
  running: "accent",
  paused: "warn",
  done: "ok",
  failed: "bad",
  cancelled: "neutral",
};

export function eta(s: number | null): string {
  if (s == null || !Number.isFinite(s)) return "";
  if (s < 60) return t("{s} s left", { s: Math.ceil(s) });
  if (s < 3600) return t("{s} min left", { s: Math.ceil(s / 60) });
  const h = Math.floor(s / 3600);
  return t("{h} h {h2} min left", { h, h2: Math.round((s - h * 3600) / 60) });
}

function fileName(path: string): string {
  return path.split("/").pop() ?? path;
}

// The download queue: progress, speed and time left, pause / resume / cancel. The queue lives
// in the Anvil home, so it survives a restart and resumes by itself.
export default function DownloadsPanel({ onDone }: { onDone?: (item: DownloadItem) => void }) {
  const [items, setItems] = useState<DownloadItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const states = useRef<Map<string, DownloadState>>(new Map());
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  function apply(next: DownloadItem[]) {
    for (const i of next) {
      const before = states.current.get(i.id);
      if (i.state === "done" && before !== undefined && before !== "done") onDoneRef.current?.(i);
      states.current.set(i.id, i.state);
    }
    setItems(next);
  }

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    api.downloadsList().then((l) => !cancelled && apply(l)).catch((e) => setError(errorText(e)));
    api
      .onDownloads((l) => apply(l))
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  async function act(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
      apply(await api.downloadsList());
    } catch (e) {
      setError(errorText(e));
    }
  }

  function cancel(i: DownloadItem) {
    if (!window.confirm(t("Cancel {path}? The partly downloaded data is deleted.", { path: fileName(i.path) }))) return;
    void act(() => api.downloadCancel(i.id));
  }

  const active = items.filter((i) => i.state === "running");
  const totalSpeed = active.reduce((n, i) => n + i.speed_bps, 0);

  return (
    <Card as="section" className="downloads">
      <CardHeader
        title={t("Downloads")}
        icon={<span className="stat-icon"><Icon name="download" size={15} /></span>}
        actions={
          items.length > 0 && (
            <>
              <span className="small muted">{active.length > 0 ? t("{active} downloading at {totalSpeed}/s", { active: active.length, totalSpeed: bytes(totalSpeed) }) : t("Nothing downloading")}</span>
              <Button size="sm" variant="ghost" icon="check" onClick={() => void act(() => api.downloadsClearFinished())} disabled={!items.some((i) => ["done", "failed", "cancelled"].includes(i.state))}>
                {t("Clear finished")}
              </Button>
            </>
          )
        }
      />
      {error && <Notice tone="error">{error}</Notice>}
      {items.length === 0 ? (
        <p className="small muted">{t("No downloads. Files you download from Hugging Face are queued here and resume after a restart.")}</p>
      ) : (
        <div className="stack">
          {items.map((i) => {
            const frac = i.total > 0 ? Math.min(1, i.downloaded / i.total) : 0;
            const name = fileName(i.path);
            const live = i.state === "running" || i.state === "queued";
            return (
              <div key={i.id} className="download-row" role="group" aria-label={name}>
                <div className="row" style={{ flexWrap: "nowrap" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                      <strong className="truncate">{name}</strong>
                      <Badge tone={TONE[i.state]} dot={i.state === "running"}>{t(LABEL[i.state])}</Badge>
                    </div>
                    <p className="small subtle mono truncate">{t("from {repo}", { repo: i.repo })}</p>
                  </div>
                  <div className="row" style={{ flexWrap: "nowrap", gap: 4 }}>
                    {live && (
                      <Button size="sm" variant="ghost" icon="stop" aria-label={t("Pause {name}", { name })} title={t("Pause")} onClick={() => void act(() => api.downloadPause(i.id))} />
                    )}
                    {/* The next step after a download: load it. */}
                    {i.state === "done" && /\.gguf$/i.test(name) && (
                      <RunModelButton target={{ path: i.dest, file_name: name, name: null }} label={name} />
                    )}
                    {(i.state === "paused" || i.state === "failed") && (
                      <Button size="sm" icon="play" aria-label={t("Resume {name}", { name })} onClick={() => void act(() => api.downloadResume(i.id))}>{t("Resume")}</Button>
                    )}
                    {i.state !== "done" && i.state !== "cancelled" ? (
                      <Button size="sm" variant="ghost" icon="x" aria-label={t("Cancel {name}", { name })} title={t("Cancel")} onClick={() => cancel(i)} />
                    ) : (
                      <Button size="sm" variant="ghost" icon="trash" aria-label={t("Remove {name} from the list", { name })} title={t("Remove from the list")} onClick={() => void act(() => api.downloadRemove(i.id))} />
                    )}
                  </div>
                </div>
                <ProgressBar label={t("Download of {name}", { name })} value={frac * 100} max={100} size="lg" tone={i.state === "done" ? "ok" : i.state === "failed" ? "bad" : i.state === "paused" ? "warn" : undefined} />
                <p className="small muted num">
                  {i.total > 0 ? `${bytes(i.downloaded)} / ${bytes(i.total)} (${Math.round(frac * 100)}%)` : `${bytes(i.downloaded)}`}
                  {i.state === "running" && i.speed_bps > 0 ? ` · ${bytes(i.speed_bps)}/s · ${eta(i.eta_s)}` : ""}
                  {i.state === "running" && i.connections > 1 ? t(" · {connections} connections", { connections: i.connections }) : ""}
                </p>
                {i.state === "running" && i.notice && <p className="small" style={{ color: "var(--warn)" }}>{i.notice}</p>}
                {i.error && <p className="small" style={{ color: "var(--bad)" }}>{errorText(i.error)}</p>}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
