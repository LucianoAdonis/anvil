// The newcomer's first steps, shared by Home's "Get started" list and the first-run guide: install
// the recommended engine in place, queue the first model, and follow the download queue.
import { t } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { api, ENGINE_NAMES, type DownloadItem, type EngineKind, type SuggestedEntry } from "../../lib/api";
import { bytes, errorText, pct } from "../../lib/format";
import { refreshEngines } from "../../lib/engineStatus";
import { pickFirstModel } from "../../lib/recommend";
import { installEngine } from "../../lib/setupAll";
import { Button, EmptyState, type ButtonVariant } from "../ui";

/** The button's words say what it does: where the engine comes from. */
export function installLabel(kind: EngineKind): string {
  return kind === "llamacpp" ? t("Install llama.cpp (official GitHub release)") : t("Install {kind}", { kind: ENGINE_NAMES[kind] });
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
        setError(e.message || t("The install failed."));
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

  if (state === "done") return <span className="small">{t("{kind} is installed.", { kind: ENGINE_NAMES[kind] })}</span>;
  return (
    <>
      <Button variant={variant} size={size} icon="download" loading={state === "busy"} onClick={() => void go()}>
        {state === "busy" ? t("Installing {kind}", { kind: ENGINE_NAMES[kind] }) : installLabel(kind)}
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
  const doing = i.state === "paused" ? t("Paused {name}", { name }) : i.state === "queued" ? t("Waiting to download {name}", { name }) : t("Downloading {name}", { name });
  return i.total > 0 ? `${doing}, ${t("{percent} of {size}", { percent: pct(i.downloaded / i.total), size: bytes(i.total) })}` : doing;
}

/** Where a model picker would be empty: the first model that fits (one click to queue it), a way
 *  to Discover, or the download already running. Used by the Launch dialog on Engines. */
export function NoModelYet({ onBrowse }: { onBrowse: () => void }) {
  const downloads = useDownloads();
  const [suggested, setSuggested] = useState<SuggestedEntry[] | null>(null);
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.suggestedModels().then((s) => setSuggested(s ?? [])).catch(() => setSuggested([]));
  }, []);
  const pending = activeDownload(downloads);
  const first = suggested ? pickFirstModel(suggested) : null;
  return (
    <EmptyState title={t("No GGUF files in your library yet")} compact action={
      <>
        {!pending && first && !first.downloaded && !queued && (
          <Button size="sm" icon="download" onClick={() => void queueFirstModel(first).then(() => setQueued(true)).catch((e) => setError(errorText(e)))}>
            {t("Download {name} ({model})", { name: first.model.name, model: bytes(first.model.bytes) })}
          </Button>
        )}
        <Button size="sm" variant="ghost" icon="sparkles" onClick={onBrowse}>{t("Browse models")}</Button>
      </>
    }>
      {pending ? t("{pending}. Launch can use it when it finishes.", { pending: downloadLine(pending) }) : queued ? t("Added to downloads. Launch can use it when it finishes.") : t("Launch needs a model file. Download one that fits this PC, or pick another on Discover.")}
      {error && <span className="small" role="alert" style={{ display: "block", color: "var(--bad)" }}>{error}</span>}
    </EmptyState>
  );
}
