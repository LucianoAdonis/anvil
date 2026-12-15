// The newcomer's first steps, shared by Home's "Get started" list and the first-run guide: install
// the recommended engine in place, queue the first model, and follow the download queue.
import { useEffect, useRef, useState } from "react";
import { api, engineMoreApi, ENGINE_NAMES, type DownloadItem, type EngineKind, type SuggestedEntry } from "../../lib/api";
import { bytes, errorText, pct } from "../../lib/format";
import { refreshEngines } from "../../lib/engineStatus";
import { Button, type ButtonVariant } from "../ui";

/** Install an engine the way the Engines card does: a release file (KoboldCpp, llamafile,
 *  llama-swap) or the managed installer. Returns the job id. */
export async function installEngine(kind: EngineKind): Promise<number> {
  const catalog = await api.engineCatalog();
  const plan = catalog.find((c) => c.info.kind === kind)?.plan;
  return plan?.release ? engineMoreApi.installRelease(kind) : api.engineInstall(kind);
}

/** The button's words say what it does: where the engine comes from. */
export function installLabel(kind: EngineKind): string {
  return kind === "llamacpp" ? "Install llama.cpp (official GitHub release)" : `Install ${ENGINE_NAMES[kind]}`;
}

/** Installs one engine and follows its job; `onDone` runs when it finished well. */
export function InstallEngineButton({ kind, variant = "primary", size, onDone }: { kind: EngineKind; variant?: ButtonVariant; size?: "sm" | "md"; onDone?: () => void }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const job = useRef<number | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    let off: (() => void) | undefined;
    let disposed = false;
    api.onJobDone((e) => {
      if (e.kind !== "install" || e.job !== job.current) return;
      job.current = null;
      if (e.ok) {
        setState("done");
        void refreshEngines({ force: true });
        onDoneRef.current?.();
      } else {
        setState("idle");
        setError(e.message || "The install failed.");
      }
    }).then((fn) => { if (disposed) fn(); else off = fn; }).catch(() => {});
    return () => { disposed = true; off?.(); };
  }, []);

  async function go() {
    setError(null);
    setState("busy");
    try {
      job.current = await installEngine(kind);
    } catch (e) {
      setState("idle");
      setError(errorText(e));
    }
  }

  if (state === "done") return <span className="small">{ENGINE_NAMES[kind]} is installed.</span>;
  return (
    <>
      <Button variant={variant} size={size} icon="download" loading={state === "busy"} onClick={() => void go()}>
        {state === "busy" ? `Installing ${ENGINE_NAMES[kind]}` : installLabel(kind)}
      </Button>
      {error && <span className="small" role="alert" style={{ color: "var(--bad)" }}>{error}</span>}
    </>
  );
}

/** Queue a suggested model in the download queue. */
export function queueFirstModel(entry: SuggestedEntry): Promise<DownloadItem> {
  return api.downloadEnqueue({ repo: entry.model.repo, path: entry.model.file, sha256: null, size: entry.model.bytes });
}

/** The download queue, live. */
export function useDownloads(): DownloadItem[] {
  const [items, setItems] = useState<DownloadItem[]>([]);
  useEffect(() => {
    let off: (() => void) | undefined;
    let disposed = false;
    api.downloadsList().then((l) => { if (!disposed) setItems(l ?? []); }).catch(() => {});
    api.onDownloads((l) => setItems(l)).then((fn) => { if (disposed) fn(); else off = fn; }).catch(() => {});
    return () => { disposed = true; off?.(); };
  }, []);
  return items;
}

/** The download still in the queue (running, queued or paused), if any. */
export function activeDownload(items: DownloadItem[]): DownloadItem | null {
  return items.find((i) => i.state === "running") ?? items.find((i) => i.state === "queued" || i.state === "paused") ?? null;
}

/** "Downloading Qwen3.5-9B-Q4_K_M.gguf, 42% of 5.3 GiB" */
export function downloadLine(i: DownloadItem): string {
  const name = i.path.split("/").pop() ?? i.path;
  const verb = i.state === "paused" ? "Paused" : i.state === "queued" ? "Waiting to download" : "Downloading";
  return i.total > 0 ? `${verb} ${name}, ${pct(i.downloaded / i.total)} of ${bytes(i.total)}` : `${verb} ${name}`;
}
