import { useEffect, useRef, useState } from "react";
import { api, type DownloadItem, type DownloadState } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";

const PILL: Record<DownloadState, string> = {
  queued: "pill",
  running: "pill ok",
  paused: "pill warn",
  done: "pill ok",
  failed: "pill bad",
  cancelled: "pill",
};

export function eta(s: number | null): string {
  if (s == null || !Number.isFinite(s)) return "";
  if (s < 60) return `${Math.ceil(s)} s left`;
  if (s < 3600) return `${Math.ceil(s / 60)} min left`;
  const h = Math.floor(s / 3600);
  return `${h} h ${Math.round((s - h * 3600) / 60)} min left`;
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
    if (!window.confirm(`Cancel ${fileName(i.path)}? The partly downloaded data is deleted.`)) return;
    void act(() => api.downloadCancel(i.id));
  }

  const active = items.filter((i) => i.state === "running");
  const totalSpeed = active.reduce((n, i) => n + i.speed_bps, 0);

  return (
    <section className="downloads">
      <h3>Downloads</h3>
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {items.length === 0 ? (
        <p className="muted">No downloads. Files you download from Hugging Face are queued here and resume after a restart.</p>
      ) : (
        <>
          <div className="toolbar">
            <span className="muted">{active.length > 0 ? `${active.length} downloading at ${bytes(totalSpeed)}/s` : "Nothing downloading"}</span>
            <button onClick={() => void act(() => api.downloadsClearFinished())} disabled={!items.some((i) => ["done", "failed", "cancelled"].includes(i.state))}>
              Clear finished
            </button>
          </div>
          <div className="cards">
            {items.map((i) => {
              const frac = i.total > 0 ? Math.min(1, i.downloaded / i.total) : 0;
              const name = fileName(i.path);
              return (
                <div key={i.id} className="card" role="group" aria-label={name}>
                  <p>
                    <strong>{name}</strong> <span className={PILL[i.state]}>{i.state}</span>
                  </p>
                  <p className="muted mono">from {i.repo}</p>
                  <div className="bar" role="progressbar" aria-valuenow={Math.round(frac * 100)} aria-valuemin={0} aria-valuemax={100}>
                    <span style={{ width: `${frac * 100}%` }} />
                  </div>
                  <p className="mono muted">
                    {i.total > 0 ? `${bytes(i.downloaded)} / ${bytes(i.total)} (${Math.round(frac * 100)}%)` : `${bytes(i.downloaded)}`}
                    {i.state === "running" && i.speed_bps > 0 ? ` · ${bytes(i.speed_bps)}/s · ${eta(i.eta_s)}` : ""}
                    {i.state === "running" && i.connections > 1 ? ` · ${i.connections} connections` : ""}
                  </p>
                  {i.error && <p className="notice error">{i.error}</p>}
                  <div className="toolbar">
                    {(i.state === "running" || i.state === "queued") && (
                      <button onClick={() => void act(() => api.downloadPause(i.id))}>Pause {name}</button>
                    )}
                    {(i.state === "paused" || i.state === "failed") && (
                      <button onClick={() => void act(() => api.downloadResume(i.id))}>Resume {name}</button>
                    )}
                    {i.state !== "done" && i.state !== "cancelled" ? (
                      <button className="danger" onClick={() => cancel(i)}>
                        Cancel {name}
                      </button>
                    ) : (
                      <button onClick={() => void act(() => api.downloadRemove(i.id))}>Remove {name} from the list</button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
