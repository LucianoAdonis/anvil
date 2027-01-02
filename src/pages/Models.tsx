import ModelIcon from "../components/ModelIcon";
import { msg, rich, t } from "../lib/i18n";
import { FromData } from "../lib/fromData";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, ENGINE_NAMES, modelBytes, runnableFile, storageApi, type EngineKind, type StorageAdviceItem } from "../lib/api";
import SharedStorage from "../components/SharedStorage";
import FitDetails from "../components/library/FitDetails";
import { HfSignIn, useHfToken } from "../components/help/HfAccount";
import DownloadsPanel from "../components/library/DownloadsPanel";
import AdoptFolders from "../components/library/AdoptFolders";
import MlxLibrary from "../components/library/MlxLibrary";
import MemoryPlanner from "../components/library/MemoryPlanner";
import LibraryBrowser from "../components/library/LibraryBrowser";
import MoveModel from "../components/library/MoveModel";
import RemoveModel from "../components/library/RemoveModel";
import Maintenance from "../components/library/Maintenance";
import StorageInventory from "../components/library/StorageInventory";
import DiskUse from "../components/library/DiskUse";
import type { DownloadItem, MoveOutcome, RemoveOutcome, HfModelInfo, FitEstimate, GgufInfo, LibraryFile, SuggestedEntry, HfModel, HfFile, FitLabel } from "../lib/api";
import { bytes, errorText, pct, date, num } from "../lib/format";
import { Tip } from "../components/Tip";
import { tipSlug } from "../lib/tips";
import { useExperience } from "../lib/experience";
import { Badge, Button, Card, Chip, EmptyState, Icon, Notice, PageHeader, ProgressBar, SegmentedControl, Skeleton, TableWrap } from "../components/ui";
import { HelpTip } from "../components/help/HelpTip";
import RunModelButton from "../components/engines/RunModelButton";
import DownloadConfirm from "../components/library/DownloadConfirm";
import { budgetOf, diskFor, downloadWarning, FIT_BADGE, missingParts, projectorOf, quantOptions, type Budget, type DownloadWarning, type RepoQuant } from "../components/library/downloadCheck";
import type { Disk } from "../lib/api";
import { INTENT_EVENT, takeIntent } from "../lib/intents";
import { useGoTo } from "../lib/nav";

type Tab = "library" | "downloads" | "storage";

function localKey(path: string) {
  const normalized = path.replace(/\\/g, "/").replace(/^\/\/\?\//, "");
  return /^[A-Za-z]:/.test(normalized) ? normalized.toLowerCase() : normalized;
}

const TIER: Record<SuggestedEntry["model"]["tier"], string> = { starter: msg("Starter"), workstation: msg("Workstation"), large: msg("Large") };
const CONTEXT_PRESETS = [8192, 32768, 131072];
const SEARCH_IDEAS = ["Qwen3.6", "Gemma 3", "Llama 3.1", "Mistral Small"];

export default function Models() {
  const [files, setFiles] = useState<LibraryFile[]>([]);
  const [filesLoaded, setFilesLoaded] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const scanSeq = useRef(0);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [ggufInfo, setGgufInfo] = useState<GgufInfo | null | undefined>(undefined);
  const detailsRef = useRef<HTMLElement>(null);
  const [selection, setSelection] = useState(0);
  useLayoutEffect(() => {
    if (!selection) return;
    const panel = detailsRef.current;
    // The list can be long. Jump directly to the action even when the columns stack.
    const action = panel?.querySelector<HTMLButtonElement>(".card-head button, .card-section > button");
    (action ?? panel)?.focus({ preventScroll: true });
    const main = panel?.closest("main");
    if (main) main.scrollTop = 0;
  }, [selection]);
  const [fitEstimate, setFitEstimate] = useState<FitEstimate | null>(null);
  const [context, setContext] = useState(32768);
  const [kvCache, setKvCache] = useState("f16");
  const [planning, setPlanning] = useState(false);
  const validContext = Number.isSafeInteger(context) && context > 0;
  const [exposeResult, setExposeResult] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [partsNote, setPartsNote] = useState<string | null>(null);

  // Hugging Face state
  const [hfQuery, setHfQuery] = useState("");
  const [hfModels, setHfModels] = useState<HfModel[]>([]);
  const [hfFiles, setHfFiles] = useState<HfFile[]>([]);
  const [selectedRepo, setSelectedRepo] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [listing, setListing] = useState(false);
  const repoSeq = useRef(0);

  // Unfinished downloads in the persisted queue, as `repo/path`: the "Downloading" badges follow
  // the queue, so they clear when a download finishes, fails or is cancelled.
  const [inFlight, setInFlight] = useState<Set<string>>(new Set());
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // Download the repository's vision projector with a model (on by default).
  const [includeVision, setIncludeVision] = useState(true);
  const [repoGated, setRepoGated] = useState(false);
  const hf = useHfToken();
  const [hfOpen, setHfOpen] = useState(false);

  const [suggestedModels, setSuggestedModels] = useState<SuggestedEntry[]>([]);
  const [suggestedError, setSuggestedError] = useState<string | null>(null);

  // What this PC can hold and where downloads land, for the check before a download.
  const [budget, setBudget] = useState<Budget | null>(null);
  const [disk, setDisk] = useState<Disk | null>(null);
  // Every disk and the Anvil library folder, to show where each model is and to move it.
  const [disks, setDisks] = useState<Disk[]>([]);
  const [libraryDir, setLibraryDir] = useState("");
  const [moving, setMoving] = useState<LibraryFile | null>(null);
  const [removing, setRemoving] = useState<LibraryFile | null>(null);
  const [removeNote, setRemoveNote] = useState<string | null>(null);
  const [moveNote, setMoveNote] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([api.hardware(), api.appInfo()])
      .then(([hw, info]) => {
        if (!live) return;
        setBudget(budgetOf(hw));
        setDisk(diskFor(hw.disks, `${info.home}/models`));
        setDisks(hw.disks);
        setLibraryDir(t("{home}{includes}models", { home: info.home, includes: info.home.includes("\\") ? "\\" : "/" }));
      })
      .catch(() => { /* Browsing is available without hardware or disk information. */ });
    return () => {
      live = false;
    };
  }, []);
  const [confirm, setConfirm] = useState<{ warning: DownloadWarning; go: () => void; smaller?: () => void } | null>(null);
  const askSeq = useRef(0);

  const [activeTab, setActiveTab] = useState<Tab>("library");
  const { showGuidance, isExpert } = useExperience();
  const [downloadFilterQuant, setDownloadFilterQuant] = useState("");
  // Warns when downloads land on a hard drive or a clearly slower drive (Hardware, Storage).
  const [storageHint, setStorageHint] = useState<StorageAdviceItem | null>(null);
  useEffect(() => {
    storageApi.hint().then(setStorageHint).catch(() => setStorageHint(null));
  }, []);

  // A download, import or manual refresh can overtake the initial scan.
  const refreshLibrary = useCallback(async () => {
    const seq = ++scanSeq.current;
    setScanning(true);
    setScanError(null);
    try {
      const next = await api.libraryScan();
      if (seq !== scanSeq.current) return false;
      setFiles(next);
      setFilesLoaded(true);
      setSelectedPath((current) => current && next.some((f) => f.path === current) ? current : null);
      return true;
    } catch (e) {
      if (seq === scanSeq.current) setScanError(errorText(e));
      return false;
    } finally {
      if (seq === scanSeq.current) setScanning(false);
    }
  }, []);
  useEffect(() => {
    const pending = scanSeq;
    void refreshLibrary();
    return () => { ++pending.current; };
  }, [refreshLibrary]);

  // Follow the download queue: in-flight files, and a library rescan when one finishes.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    const states = new Map<string, string>();
    const apply = (items: DownloadItem[]) => {
      let finished = false;
      for (const i of items) {
        const before = states.get(i.id);
        if (i.state === "done" && before !== undefined && before !== "done") finished = true;
        states.set(i.id, i.state);
      }
      setInFlight(new Set(items.filter((i) => i.state === "queued" || i.state === "running" || i.state === "paused").map((i) => `${i.repo}/${i.path}`)));
      if (finished) void refreshLibrary();
    };
    api.downloadsList().then((l) => { if (!disposed) apply(l); }).catch(() => { /* The Downloads panel reports queue errors. */ });
    api
      .onDownloads(apply)
      .then((fn) => { if (disposed) fn(); else unlisten = fn; })
      .catch(() => { /* Manual refresh still works without queue events. */ });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshLibrary]);

  useEffect(() => {
    api.suggestedModels()
      .then(setSuggestedModels)
      .catch((e) => setSuggestedError(errorText(e)));
  }, []);

  const [hfInfo, setHfInfo] = useState<HfModelInfo | null>(null);
  const [lookup, setLookup] = useState<"idle" | "loading" | "error">("idle");
  const selectSeq = useRef(0);
  const selectedFile = files.find((f) => f.path === selectedPath) ?? null;
  const selectedIncomplete = !!selectedFile && !runnableFile(selectedFile);

  // `select:<path>` (a finished download's "Run it" toast): open that file, where Run loads it.
  const goTo = useGoTo();
  const selectRef = useRef<(path: string) => void>(() => { /* Assigned before the intent listener runs. */ });
  useEffect(() => {
    const go = () => {
      const intent = takeIntent("models");
      if (!intent?.startsWith("select:")) return;
      setActiveTab("library");
      void refreshLibrary();
      selectRef.current(intent.slice("select:".length));
    };
    go();
    window.addEventListener(INTENT_EVENT, go);
    return () => window.removeEventListener(INTENT_EVENT, go);
  }, [refreshLibrary]);

  const handleSelectFile = (path: string) => {
    setSelection(++selectSeq.current);
    setSelectedPath(path);
    setLookup("idle");
    setHfInfo(null);
    setExposeResult(null);
    setPartsNote(null);
    setRepairing(false);
    setMoveNote(null);
  };

  // The scanner infers repository IDs from two folder names. Only send one to Hugging
  // Face when the user has seen the ID and explicitly requested a lookup.
  const lookupRepo = async (repo: string) => {
    const seq = selectSeq.current;
    setLookup("loading");
    const info = await api.hfModelInfo(repo).catch(() => null);
    if (seq !== selectSeq.current) return;
    setHfInfo(info);
    setLookup(info ? "idle" : "error");
  };

  // Reread when a scan sees new shards or a replacement at the same path.
  useEffect(() => {
    setPlanning(false);
    setGgufInfo(undefined);
    if (!selectedPath) return;
    let live = true;
    api.ggufInfo(selectedPath).catch(() => null).then((info) => {
      if (live) setGgufInfo(info);
    });
    return () => { live = false; };
  }, [selectedPath, selection, files]);

  useEffect(() => {
    setFitEstimate(null);
    if (!selectedPath || !validContext || selectedIncomplete) return;
    let live = true;
    api.fitEstimate(selectedPath, context, kvCache).catch(() => null).then((est) => {
      if (live) setFitEstimate(est ?? null);
    });
    return () => { live = false; };
  }, [selectedPath, selection, files, context, validContext, kvCache, selectedIncomplete]);

  const handleExpose = async () => {
    if (!selectedPath) return;
    try {
      const mode = await api.modelExpose(selectedPath, "lmstudio", false);
      setExposeResult(mode);
    } catch (e) {
      setExposeResult(errorText(e));
    }
  };

  // ─── Hugging Face search & download ─────────────────────────────

  const handleHfSearch = async (query: string) => {
    if (!query.trim()) return;
    const seq = ++repoSeq.current;
    setSelectedRepo(null);
    setHfFiles([]);
    setHfModels([]);
    setDownloadError(null);
    setListing(false);
    setSearching(true);
    try {
      const models = await api.hfSearch(query);
      if (seq === repoSeq.current) setHfModels(models);
    } catch (e) {
      if (seq === repoSeq.current) setDownloadError(t("Search failed: {why}", { why: errorText(e) }));
    } finally {
      if (seq === repoSeq.current) setSearching(false);
    }
  };

  const handleHfModelClick = async (repo: string) => {
    const seq = ++repoSeq.current;
    setSearching(false);
    setSelectedRepo(repo);
    setRepoGated(false);
    setHfFiles([]);
    setDownloadError(null);
    setListing(true);
    try {
      const [list, info] = await Promise.all([api.hfFiles(repo), api.hfModelInfo(repo).catch(() => null)]);
      if (seq !== repoSeq.current) return;
      setRepoGated(!!info?.gated);
      setHfFiles(list);
    } catch (e) {
      if (seq === repoSeq.current) setDownloadError(t("Could not read {repo}. {why}", { repo, why: errorText(e) }));
    } finally {
      if (seq === repoSeq.current) setListing(false);
    }
  };

  // Match the actual destination used by the queue. Another folder or repository can have
  // a GGUF with the same basename, and split parts must all be beside the first.
  const destinations = useMemo(() => {
    const paths = new Map<string, LibraryFile>();
    for (const f of files) for (const path of [f.path, ...(f.also_at ?? [])]) paths.set(localKey(path), f);
    return paths;
  }, [files]);
  const onDisk = (repo: string, remote: HfFile) => destinations.get(localKey(`${libraryDir}/${repo}/${remote.path.split("/").pop()}`));

  const handleDownload = async (repo: string, file: HfFile, optional = false) => {
    const { path, sha256, size } = file;
    try {
      // Queued downloads persist, resume after a restart and check disk space first (#12).
      await api.downloadEnqueue({ repo, path, sha256, size });
      setInFlight((prev) => new Set(prev).add(`${repo}/${path}`));
      return true;
    } catch (e) {
      // A projector or part already in the library or the queue is fine.
      if (optional && /already in the (library|download queue)/.test(errorText(e))) return true;
      setDownloadError(t("Could not start download of {path}: {why}", { path, why: errorText(e) }));
      return false;
    }
  };

  /** Every file of a model (all split parts), then the repository's vision projector when
   *  "Include vision" is on (read from Hugging Face when the caller has no file list). */
  const downloadModel = async (repo: string, files: HfFile[], repoFiles?: HfFile[]) => {
    for (const f of files) if (!await handleDownload(repo, f)) return;
    if (!includeVision) return;
    const list = repoFiles ?? (await api.hfFiles(repo).catch(() => [] as HfFile[]));
    const proj = projectorOf(list ?? []);
    if (proj && !onDisk(repo, proj) && !inFlight.has(`${repo}/${proj.path}`)) await handleDownload(repo, proj, true);
  };

  /** Download, or first ask when the model spills to RAM, cannot run here, or does not fit on the
   *  disk. Without a list of the repository's quants (a suggested model), the list is read from
   *  Hugging Face to offer a smaller one. */
  const askDownload = (d: { repo: string; files: HfFile[]; name: string; bytes: number; transferBytes?: number; fit: FitLabel | null; quants?: RepoQuant[]; repoFiles?: HfFile[] }) => {
    setDownloadError(null);
    const seq = ++askSeq.current;
    const check = (quants: RepoQuant[]) => downloadWarning({
      name: d.name, bytes: d.bytes, transferBytes: d.transferBytes, fit: d.fit, budget, disk,
      others: quants.filter((q) => q.complete && !q.files.some((f) => onDisk(d.repo, f) || inFlight.has(`${d.repo}/${f.path}`))),
    });
    const first = check(d.quants ?? []);
    if (!first) {
      void downloadModel(d.repo, d.files, d.repoFiles);
      return;
    }
    const show = (warning: DownloadWarning, quants: RepoQuant[]) => {
      const smaller = warning.smaller ? quants.find((q) => q.key === warning.smaller!.key) : undefined;
      setConfirm({
        warning,
        go: () => {
          ++askSeq.current;
          setConfirm(null);
          void downloadModel(d.repo, d.files, d.repoFiles);
        },
        smaller: smaller
          ? () => {
              ++askSeq.current;
              setConfirm(null);
              void downloadModel(d.repo, smaller.files, d.repoFiles);
            }
          : undefined,
      });
    };
    show(first, d.quants ?? []);
    if (!d.quants) {
      api
        .hfFiles(d.repo)
        .then((list) => {
          const quants = quantOptions(list, budget);
          const better = check(quants);
          if (better && askSeq.current === seq) show(better, quants);
        })
        .catch(() => { /* Keep the initial warning when alternatives are unavailable. */ });
    }
  };

  const filteredFiles = useMemo(() => files.filter((f) => !f.mmproj && !f.extra_shard), [files]);
  const openInLibrary = (path: string) => {
    setRemoveNote(null);
    setActiveTab("library");
    void handleSelectFile(path);
  };
  const refreshButton = <Button size="sm" icon="refresh" loading={scanning} onClick={() => void refreshLibrary()}>{t("Refresh library")}</Button>;
  const afterMove = (o: MoveOutcome) => {
    setMoving(null);
    const parts = [t("Moved to {new_path}.", { new_path: o.new_path })];
    if (o.profiles_updated.length) parts.push(t("Profiles that now use the new path: {profiles_updated}.", { profiles_updated: o.profiles_updated.join(", ") }));
    if (o.folder_added) parts.push(t("Its folder was added to your model folders."));
    if (o.left_behind.length) parts.push(t("Could not remove the original {left_behind}; delete it yourself to free the space.", { left_behind: o.left_behind.join(", ") }));
    void refreshLibrary().then((updated) => {
      if (updated && o.new_path) {
        handleSelectFile(o.new_path);
        setMoveNote(parts.join(" "));
      }
    });
    setMoveNote(parts.join(" "));
  };
  const afterRemove = (o: RemoveOutcome) => {
    const name = removing?.file_name ?? t("The model");
    setRemoving(null);
    setSelectedPath(null);
    const parts = [t("Deleted {name}: {freed_bytes} freed.", { name, freed_bytes: bytes(o.freed_bytes) })];
    if (o.failed.length) parts.push(t("Could not delete {why}.", { why: o.failed.map(([p, why]) => `${p} (${why})`).join(", ") }));
    setRemoveNote(parts.join(" "));
    void refreshLibrary();
  };
  const quantFilter = downloadFilterQuant.trim().toLowerCase();
  selectRef.current = (path) => void handleSelectFile(path);
  const repoProjector = projectorOf(hfFiles);
  const projectorPresent = !!(selectedRepo && repoProjector && onDisk(selectedRepo, repoProjector));
  const visionBytes = includeVision && repoProjector && !projectorPresent && !inFlight.has(`${selectedRepo}/${repoProjector.path}`) ? repoProjector.size : 0;
  const repoQuants = quantOptions(hfFiles, budget).map((q) => {
    const local = q.files.map((f) => onDisk(selectedRepo ?? "", f));
    const conflict = q.files.findIndex((part, i) => local[i] && part.size > 0 && local[i]?.size !== part.size);
    const missing = q.files.filter((_, i) => !local[i]);
    const transferBytes = missing.reduce((sum, file) => sum + file.size, visionBytes);
    return { ...q, local: local[0], conflict: conflict >= 0 ? local[conflict] : undefined, missing, transferBytes };
  });
  // One row per whole model: a split model's parts download together.
  const shownQuants = repoQuants.filter((q) => !quantFilter || `${q.label} ${q.key}`.toLowerCase().includes(quantFilter));
  const totalSize = filteredFiles.reduce((n, f) => n + modelBytes(f), 0);

  /** Queue the parts of a split model that are missing on disk. */
  const downloadMissingParts = async (f: LibraryFile) => {
    const repo = f.repo;
    if (!repo) return;
    const seq = selectSeq.current;
    setDownloadError(null);
    setPartsNote(null);
    setRepairing(true);
    try {
      const options = quantOptions(await api.hfFiles(repo), budget).filter((q) =>
        q.complete && q.files[0].path.split("/").pop() === f.file_name);
      if (seq !== selectSeq.current) return;
      if (options.length !== 1) {
        setPartsNote(t("Could not identify one complete set of parts in {repo}. Check the original source.", { repo }));
        return;
      }
      const parts = options[0].files;
      if (onDisk(repo, parts[0])?.path !== f.path) {
        setPartsNote(t("This file is outside the download folder. Restore its parts beside it, or download the complete model to the Anvil library."));
        return;
      }
      const present = parts.flatMap((part) => {
        const local = onDisk(repo, part);
        return local ? [local] : [];
      });
      if (parts.some((part) => {
        const local = onDisk(repo, part);
        return local && part.size > 0 && local.size !== part.size;
      })) {
        setPartsNote(t("A local part has a different size. Review the model in Storage before mixing versions."));
        return;
      }
      const missing = missingParts(f.file_name, present.map((x) => x.file_name), parts)
        .filter((part) => !inFlight.has(`${repo}/${part.path}`));
      for (const m of missing) {
        if (!await handleDownload(repo, m, true)) {
          if (seq === selectSeq.current) setPartsNote(t("Some parts could not be queued. Check Downloads for details."));
          return;
        }
      }
      if (seq !== selectSeq.current) return;
      setPartsNote(missing.length ? missing.length === 1 ? t("Queued 1 missing part. See Downloads.") : t("Queued {missing} missing parts. See Downloads.", { missing: missing.length }) : t("All parts are already on disk or queued. Refresh the library after the downloads finish."));
    } catch (e) {
      if (seq === selectSeq.current) setPartsNote(errorText(e));
    } finally {
      if (seq === selectSeq.current) setRepairing(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        title={t("Models")}
        description={showGuidance ? t("Choose a model, run it, then open Chat.") : undefined}
        actions={
          <SegmentedControl<Tab>
            label={t("Models view")}
            value={activeTab}
            onChange={setActiveTab}
            options={[
              { id: "library", label: t("Library"), icon: "models", count: filteredFiles.length },
              { id: "downloads", label: t("Downloads"), icon: "download" },
              { id: "storage", label: t("Storage"), icon: "disk" },
            ]}
          />
        }
      />

      {scanError && <Notice tone="error">{t("Could not scan the library. {scanError}", { scanError })}{filesLoaded && t(" Showing the last successful scan.")}</Notice>}
      {activeTab === "storage" && (
        <div className="stack-lg">
          <div className="row">{refreshButton}</div>
          {files.length > 0 && disks.length > 0 && (
            <DiskUse files={files} disks={disks} onSelect={openInLibrary} />
          )}
          <StorageInventory files={files} onSelect={openInLibrary} />
          <Maintenance library={files} onDownloads={() => setActiveTab("downloads")} />
          <AdoptFolders onAdopted={refreshLibrary} />
          <SharedStorage />
        </div>
      )}

      {/* ═══════════ LIBRARY ═══════════ */}
      {activeTab === "library" && (
        <>
          <div className="split library-layout">
            <section>
              <div className="section-head">
                <h2>{t("Library")}</h2>
                {filteredFiles.length > 0 && <span className="hint">{filteredFiles.length === 1 ? t("1 model") : t("{filteredFiles} models", { filteredFiles: filteredFiles.length })}{t(", {totalSize} in weights", { totalSize: bytes(totalSize) })}</span>}
                <div className="actions">{refreshButton}</div>
              </div>
              {!filesLoaded && scanError ? null : !filesLoaded ? (
                <div className="model-list" role="status" aria-label={t("Scanning the library")}>
                  {[0, 1, 2].map((i) => <Skeleton key={i} height={62} />)}
                </div>
              ) : filteredFiles.length === 0 ? (
                <EmptyState
                  icon="models"
                  title={t("No models in your library")}
                  action={
                    <>
                      <Button variant="primary" icon="sparkles" onClick={() => goTo("discover")}>{t("Find a model")}</Button>
                      <Button icon="search" onClick={() => setActiveTab("downloads")}>{t("Search Hugging Face")}</Button>
                    </>
                  }
                >
                  {files.some((f) => f.extra_shard) ? (
                    <>{t("Found split files without a first part.")}{" "}<Button variant="ghost" size="sm" onClick={() => setActiveTab("storage")}>{t("Review missing parts")}</Button></>
                  ) : t("Discover estimates which models may fit this PC. Downloads appear here.")}
                </EmptyState>
              ) : (
                <LibraryBrowser models={filteredFiles} disks={disks} budget={budget} selectedPath={selectedPath} onSelect={handleSelectFile} />
              )}
              <MlxLibrary />
            </section>

            <aside ref={detailsRef} tabIndex={-1} aria-label={t("Model details")} className="library-details">
              {selectedPath ? (
                <Card>
                  <div className="card-head" style={{ alignItems: "flex-start" }}>
                    {selectedFile && <ModelIcon name={selectedFile.file_name} repo={selectedFile.repo} />}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="cell-main" style={{ overflowWrap: "anywhere" }}>{selectedFile?.file_name ?? selectedPath}</div>
                      <div className="small muted">{selectedFile ? t("{selectedFile} on disk{shards}", { selectedFile: bytes(modelBytes(selectedFile)), shards: selectedFile.shards && selectedFile.shards > 1 ? t(" in {shards} parts", { shards: selectedFile.shards }) : "" }) : ""}</div>
                    </div>
                    {!selectedIncomplete && <RunModelButton key={selectedPath} size="md" variant="primary" target={{ path: selectedPath, file_name: selectedFile?.file_name ?? null, name: null }} label={selectedFile?.file_name ?? selectedPath} />}
                  </div>
                  {selectedFile && selectedIncomplete && (
                    <div className="card-section">
                      <Notice tone="error">
                        {t("Only {shards} of {shards_expected} parts of this model are on disk, so it cannot load.", { shards: selectedFile.shards ?? 1, shards_expected: selectedFile.shards_expected! })}
                        {selectedFile.repo ? t(" Download the missing parts to finish it.") : t(" Download the missing parts from where this model came from.")}
                      </Notice>
                      {selectedFile.repo && (
                        <>
                          <p className="small muted">{t("This checks {repo} on Hugging Face and queues parts in the Anvil library.", { repo: selectedFile.repo })}</p>
                          <Button icon="download" loading={repairing} style={{ marginTop: 8 }} onClick={() => void downloadMissingParts(selectedFile)}>{t("Download the missing parts")}</Button>
                        </>
                      )}
                      {partsNote && <p className="small muted" style={{ marginTop: 6 }}>{partsNote}</p>}
                    </div>
                  )}

                  {!selectedIncomplete && (
                    <div className="run-summary" role="status">
                      {fitEstimate ? (
                        <span className={fitEstimate.verdict === "does_not_fit" ? "bad-text" : undefined}>
                          {t("Estimated at {context} tokens · {total_bytes} ·", { context: num(context), total_bytes: bytes(fitEstimate.total_bytes) })}{" "}
                          {fitEstimate.verdict === "fits_vram" ? t("Likely fits in GPU memory") : fitEstimate.verdict === "partial_offload" ? t("May need slower CPU offload") : t("Likely too large")}
                        </span>
                      ) : t("Run checks your installed engines before you confirm.")}
                    </div>
                  )}
                  <div className="card-foot" style={{ flexWrap: "wrap" }}>
                    <Button icon="link" onClick={handleExpose}>{t("Add to LM Studio")}</Button>
                    {selectedFile && <Button icon="folder" onClick={() => setMoving(selectedFile)}>{t("Move to another disk")}</Button>}
                    {selectedFile && <Button variant="ghost" icon="trash" onClick={() => setRemoving(selectedFile)}>{t("Delete")}</Button>}
                    {exposeResult && (
                      <span className="small muted">
                        {exposeResult === "hardlink" && t("Added as a hard link (no extra disk space).")}
                        {exposeResult === "symlink" && t("Added as a symbolic link.")}
                        {exposeResult === "copy" && t("Copied.")}
                        {exposeResult === "existing" && t("Already there.")}
                        {!["hardlink", "symlink", "copy", "existing"].includes(exposeResult) && <span style={{ color: "var(--bad)" }}>{exposeResult}</span>}
                      </span>
                    )}
                  </div>
                  {moveNote && <div className="card-section"><Notice tone="success">{moveNote}</Notice></div>}
                  <details className="card-section model-technical" open={isExpert}>
                    <summary>{t("Model details and memory estimate")}</summary>
                    <p className="small muted">{t("These settings change the estimate only. Run uses the engine’s launch settings.")}</p>
                    {ggufInfo ? (
                      <>
                        <div className="card-section">
                          <div className="fieldset-title">{t("Header")}</div>
                          <div className="kv-grid">
                            <div className="kv"><div className="k">{t("Architecture")}</div><div className="v">{ggufInfo.architecture ?? "unknown"}</div></div>
                            <div className="kv"><div className="k">{t("Layers")}</div><div className="v">{ggufInfo.block_count ?? "n/a"}</div></div>
                            <div className="kv"><div className="k">{t("Trained context")}</div><div className="v">{ggufInfo.context_length != null ? t("{context_length} tokens", { context_length: num(ggufInfo.context_length) }) : "n/a"}</div></div>
                            <div className="kv"><div className="k">{t("KV heads")}</div><div className="v">{ggufInfo.head_count_kv ?? "n/a"}</div></div>
                            <div className="kv"><div className="k">{t("Experts")}</div><div className="v">{ggufInfo.expert_count ?? "none"}</div></div>
                            <div className="kv"><div className="k">{t("Name")}</div><div className="v" title={ggufInfo.name ?? undefined}>{ggufInfo.name ?? "n/a"}</div></div>
                          </div>
                        </div>

                        <div className="card-section">
                          <div className="fieldset-title">{rich("VRAM fit {help}", { help: <HelpTip term="fit" /> })}</div>
                          <div className="form-2">
                            <label>
                              <span>{rich("Context {help}", { help: <HelpTip term="context" /> })}</span>
                              <input type="number" min={1} step={1} aria-invalid={!validContext} value={context || ""} onChange={(e) => setContext(Number(e.target.value))} />
                            </label>
                            <label>
                              <span>{rich("KV cache {help}", { help: <HelpTip term="kv-cache-quant" /> })}</span>
                              <select value={kvCache} onChange={(e) => setKvCache(e.target.value)}>
                                <option value="f16">f16</option>
                                <option value="q8_0">q8_0</option>
                                <option value="q4_0">q4_0</option>
                              </select>
                            </label>
                          </div>
                          <div className="chips" style={{ marginTop: 8 }} role="group" aria-label={t("Context presets")}>
                            {CONTEXT_PRESETS.map((c) => (
                              <Button key={c} size="sm" variant={context === c ? "primary" : "secondary"} aria-pressed={context === c} onClick={() => setContext(c)}>
                                {c / 1024}K
                              </Button>
                            ))}
                          </div>

                          {!validContext && <p className="small bad-text" role="alert">{t("Enter a positive whole number of tokens.")}</p>}
                          {!!ggufInfo.context_length && context > ggufInfo.context_length && (
                            <p className="small bad-text">{t("Above the trained context of {context_length} tokens. Check the model’s long-context support before running it.", { context_length: num(ggufInfo.context_length) })}</p>
                          )}
                          {!selectedIncomplete && (
                            <Button size="sm" style={{ marginTop: 8 }} disabled={!validContext} onClick={() => setPlanning(true)}>
                              {t("Compare contexts and caches")}
                            </Button>
                          )}

                          {fitEstimate && !selectedIncomplete && (
                            <div className="verdict" style={{ marginTop: 12 }}>
                              <div className="row" style={{ justifyContent: "space-between" }}>
                                {fitEstimate.verdict === "fits_vram" && <Badge tone="ok" dot>{t("Fits in VRAM")}</Badge>}
                                {fitEstimate.verdict === "partial_offload" && (
                                  <Badge tone="warn" dot>{t("Needs partial offload ({gpu_fraction} on GPU)", { gpu_fraction: pct(fitEstimate.gpu_fraction) })}</Badge>
                                )}
                                {fitEstimate.verdict === "does_not_fit" && <Badge tone="bad" dot>{t("Does not fit")}</Badge>}
                                <span className="small muted num" title={t("An estimate from the GGUF header and this PC's memory")}>{t("Total: about {total_bytes} (estimate)", { total_bytes: bytes(fitEstimate.total_bytes) })}</span>
                              </div>
                              <ProgressBar
                                label={t("Share of the model on the GPU")}
                                value={fitEstimate.gpu_fraction}
                                tone={fitEstimate.verdict === "fits_vram" ? "ok" : fitEstimate.verdict === "partial_offload" ? "warn" : "bad"}
                              />
                              <FitDetails estimate={fitEstimate} info={ggufInfo} />
                            </div>
                          )}
                        </div>
                      </>
                    ) : ggufInfo === null ? (
                      <p className="small muted">{t("Could not read the model header. Check the file or select it again.")}</p>
                    ) : (
                      <div className="card-section stack" role="status" aria-label={t("Loading model info")}>
                        <span className="sr-only">{t("Loading model info...")}</span>
                        <Skeleton height={48} />
                        <Skeleton width="70%" />
                        <Skeleton width="50%" />
                      </div>
                    )}
                    {selectedFile?.also_at && selectedFile.also_at.length > 0 && (
                      <div className="small muted" style={{ overflowWrap: "anywhere" }} title={selectedFile.also_at.join("\n")}>
                        {t("Also at {also_at} (the same file, linked; it takes no extra space)", { also_at: selectedFile.also_at.join(", ") })}
                      </div>
                    )}
                    {selectedFile?.repo && !hfInfo && (
                      <div className="card-section stack small">
                        <p className="muted">{t("Send {repo} to Hugging Face to check the license and base model. This ID comes from the folder names.", { repo: selectedFile.repo })}</p>
                        <Button size="sm" loading={lookup === "loading"} onClick={() => void lookupRepo(selectedFile.repo!)}>{t("Look up on Hugging Face")}</Button>
                        {lookup === "error" && <Notice tone="warn">{t("No repository details available. Check the ID or try again.")}</Notice>}
                      </div>
                    )}
                    {hfInfo && (
                      <div className="card-section small">
                        <div className="fieldset-title">{t("Hugging Face")}</div>
                        <p>
                          <a href={`https://huggingface.co/${hfInfo.id}`} target="_blank" rel="noreferrer">{hfInfo.id}</a>
                          {hfInfo.gated && <> <Badge tone="warn">{t("Gated")}</Badge></>}
                        </p>
                        <p className="muted" style={{ marginTop: 4 }}>
                          {t("License {license} · {downloads} downloads · {likes} likes", { license: hfInfo.license ?? t("not stated"), downloads: num(hfInfo.downloads), likes: hfInfo.likes })}
                        </p>
                        {hfInfo.base_model && <p className="muted" style={{ marginTop: 2 }}>{t("Base model: {base_model}", { base_model: hfInfo.base_model })}</p>}
                      </div>
                    )}
                  </details>
                </Card>
              ) : (
                <>
                  {removeNote && <Notice tone="success">{removeNote}</Notice>}
                  <EmptyState icon="file" title={t("Select a model")}>
                    {t("Choose a file from the library. Run checks for a compatible engine before you confirm.")}
                  </EmptyState>
                </>
              )}
            </aside>
          </div>

          <section className="section">
            <div className="section-head">
              <h2>{t("Suggested models")}</h2>
              <span className="hint">{t("Picked for this PC's GPU")}</span>
              <div className="actions"><Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => goTo("discover")}>{t("More on Discover")}</Button></div>
            </div>
            {suggestedError && <Notice tone="error">{suggestedError}</Notice>}
            {!suggestedError && suggestedModels.length === 0 && (
              <EmptyState icon="sparkles" title={t("No suggestions for this PC")}>
                {t("Suggestions appear once hardware info is available and the catalog has entries.")}
              </EmptyState>
            )}
            {!suggestedError && suggestedModels.length > 0 && (
              <div className="grid-cards">
                {suggestedModels.map((entry) => {
                  const fit = FIT_BADGE[entry.fit];
                  const downloading = inFlight.has(`${entry.model.repo}/${entry.model.file}`);
                  return (
                    // A row: name, size class and tier | why | quant, size and engines | fit | action.
                    <Card key={entry.model.id} className="model-card">
                      <div className="model-card-name">
                        <ModelIcon name={entry.model.name} repo={entry.model.repo} />
                        <div>
                          <h3>{entry.model.name}</h3>
                          <div className="small muted">{entry.model.params} · {t(TIER[entry.model.tier])}</div>
                        </div>
                      </div>
                      <p className="summary"><FromData text={entry.model.summary} /></p>
                      <div className="model-card-specs">
                        <Chip accent>{entry.model.quant}</Chip>
                        <span className="fig">{bytes(entry.model.bytes)}</span>
                        <span className="small subtle">{entry.model.engines.map((k) => ENGINE_NAMES[k as EngineKind] ?? k).join(", ")}</span>
                      </div>
                      <div className="model-card-fit"><Badge tone={fit.tone} dot>{t(fit.text)}</Badge></div>
                      <div className="model-card-actions">
                        {entry.downloaded ? (
                          <>
                            <Badge tone="ok">{t("Downloaded")}</Badge>
                            <RunModelButton target={{ path: null, file_name: entry.model.file, name: null }} label={entry.model.name} />
                          </>
                        ) : (
                          <Button
                            size="sm"
                            icon="download"
                            loading={downloading}
                            aria-label={t("Download {name}", { name: entry.model.name })}
                            onClick={() =>
                              askDownload({
                                repo: entry.model.repo,
                                files: [{ path: entry.model.file, size: entry.model.bytes, sha256: null, quant: entry.model.quant }],
                                name: `${entry.model.name} ${entry.model.quant}`,
                                bytes: entry.model.bytes,
                                fit: entry.fit,
                              })
                            }
                          >
                            {t("Download")}
                          </Button>
                        )}
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* ═══════════ DOWNLOADS ═══════════ */}
      {activeTab === "downloads" && (
        <div className="stack-lg">
          {downloadError && <Notice tone="error">{downloadError}</Notice>}
          {storageHint && (
            <Tip id={`storage:${tipSlug(storageHint.title)}`} title={storageHint.title} tone={storageHint.level === "warn" ? "warn" : "info"}>
              <strong>{storageHint.title}</strong>
              <div className="small" style={{ marginTop: 2 }}>{storageHint.detail}</div>
            </Tip>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleHfSearch(hfQuery);
            }}
            className="row"
            style={{ flexWrap: "nowrap" }}
          >
            <div className="search">
              <Icon name="search" size={16} />
              <input
                type="search"
                aria-label={t("Search Hugging Face")}
                placeholder={t("Search Hugging Face for GGUF models")}
                value={hfQuery}
                onChange={(e) => setHfQuery(e.target.value)}
              />
            </div>
            <Button type="submit" variant="primary" loading={searching}>{t("Search")}</Button>
          </form>

          <DownloadsPanel onDone={() => void refreshLibrary()} />

          {hfModels.length > 0 && (
            <section>
              <div className="section-head">
                <h2>{t("Repositories")}</h2>
                <span className="hint">{t("{hfModels} found", { hfModels: hfModels.length })}</span>
              </div>
              <div className="grid-cards">
                {hfModels.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`card interactive hf-card${selectedRepo === m.id ? " selected" : ""}`}
                    aria-pressed={selectedRepo === m.id}
                    onClick={() => handleHfModelClick(m.id)}
                  >
                    <ModelIcon name={m.id} size={28} />
                    <span className="repo-id">{m.id}</span>
                    <span className="hf-stats">
                      <span><Icon name="download" size={13} />{num(m.downloads)}</span>
                      <span><Icon name="heart" size={13} />{num(m.likes)}</span>
                      {m.last_modified && <span><Icon name="clock" size={13} />{date(m.last_modified)}</span>}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {listing && <p role="status">{t("Reading repository files…")}</p>}
          {selectedRepo && !listing && !downloadError && hfFiles.length === 0 && <p className="muted">{t("No files listed for {selectedRepo}.", { selectedRepo })}</p>}
          {selectedRepo && hfFiles.length > 0 && (
            <section>
              <div className="section-head">
                <h2 className="repo-title"><ModelIcon name={selectedRepo} size={28} />{t("Models in {selectedRepo}", { selectedRepo })}</h2>
                <div className="actions">
                  {projectorPresent && <Chip>{t("Vision projector on disk")}</Chip>}
                  {repoProjector && !projectorPresent && (
                    <label className="row small" style={{ gap: 6 }}>
                      <input type="checkbox" checked={includeVision} onChange={(e) => setIncludeVision(e.target.checked)} />
                      {t("Include vision (+{size})", { size: bytes(repoProjector.size) })}
                    </label>
                  )}
                  <input
                    type="text"
                    aria-label={t("Quant filter")}
                    placeholder={t("Filter by quant, such as Q4")}
                    value={downloadFilterQuant}
                    onChange={(e) => setDownloadFilterQuant(e.target.value)}
                    style={{ width: 220 }}
                  />
                </div>
              </div>
              {repoGated && (
                <Notice tone={hf.token ? "info" : "warn"}>
                  {t("This repository is gated. Accept its license on")}{" "}<a href={`https://huggingface.co/${selectedRepo}`} target="_blank" rel="noreferrer">{t("huggingface.co")}</a>
                  {hf.token ? t(" with the account you signed in with, if you have not yet.") : <>{t(", then sign in with that account to download here.")}{" "}<Button size="sm" onClick={() => setHfOpen(true)}>{t("Sign in")}</Button></>}
                </Notice>
              )}
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      <th>{t("File")}</th>
                      <th>{t("Quant")}</th>
                      <th className="num">{t("Size")}</th>
                      <th>{t("On this PC")}</th>
                      <th><span className="sr-only">{t("Action")}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownQuants.map((q) => {
                      const first = q.files[0];
                      const fit = budget && q.complete ? FIT_BADGE[q.fit] : null;
                      const partial = q.missing.length < q.files.length;
                      const downloading = q.files.some((f) => inFlight.has(`${selectedRepo}/${f.path}`));
                      return (
                      <tr key={q.key}>
                        <td title={q.files.map((f) => f.path).join("\n")}>
                          <div className="cell-flex">
                            <Icon name="file" size={15} />
                            <span className="truncate">{first.path}</span>
                            {q.complete && q.files.length > 1 && <Chip>{t("{files} parts", { files: q.files.length })}</Chip>}
                            {!q.complete && <Badge tone="bad">{t("{files} of {expected} parts listed", { files: q.files.length, expected: q.expected })}</Badge>}
                          </div>
                        </td>
                        <td>{first.quant ? <Chip accent>{first.quant}</Chip> : <span className="muted">{t("unknown")}</span>}</td>
                        <td className="num">
                          {bytes(q.bytes)}
                          {q.complete && !q.conflict && q.missing.length > 0 && q.transferBytes !== q.bytes && (
                            <div className="small muted">{t("{transferBytes} to download", { transferBytes: bytes(q.transferBytes) })}</div>
                          )}
                        </td>
                        <td>
                          {fit ? <Badge tone={fit.tone} dot>{t(fit.text)}</Badge> : <span className="muted">{t("unknown")}</span>}
                        </td>
                        <td className="actions">
                          {!q.complete ? (
                            <span className="small muted">{t("Incomplete listing")}</span>
                          ) : downloading ? (
                            <Badge tone="accent" dot>{t("Downloading")}</Badge>
                          ) : q.conflict ? (
                            <>
                              <span className="small bad-text">{t("Different size on disk")}</span>
                              <Button size="sm" variant="ghost" onClick={() => setActiveTab("storage")}>{t("Review storage")}</Button>
                            </>
                          ) : !q.missing.length && q.local ? (
                            <Button size="sm" aria-label={t("Open {path} in Library", { path: first.path })} title={t("Destination already present. Contents have not been verified.")}
                              onClick={() => openInLibrary(q.local!.path)}>{t("Open in Library")}</Button>
                          ) : repoGated && !hf.token ? (
                            <span className="small muted">{t("Gated")}</span>
                          ) : (
                            <Button
                              size="sm"
                              icon="download"
                              aria-label={partial ? t("Download missing parts for {path}", { path: first.path }) : t("Download {path}", { path: first.path })}
                              onClick={() => askDownload({ repo: selectedRepo, files: q.missing, name: first.path.split("/").pop() ?? first.path, bytes: q.bytes, transferBytes: q.transferBytes, fit: budget ? q.fit : null, quants: repoQuants, repoFiles: hfFiles })}
                            >
                              {partial ? t("Download missing parts") : t("Download")}
                            </Button>
                          )}
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
              {shownQuants.length === 0 && (
                <p className="muted" style={{ marginTop: 10 }}>{t("No GGUF files match. Clear the filter or try another repository.")}</p>
              )}
            </section>
          )}

          {hfModels.length === 0 && selectedRepo === null && (
            <EmptyState
              icon="search"
              title={t("Search for a model")}
              action={
                <div className="chips" style={{ justifyContent: "center" }}>
                  {SEARCH_IDEAS.map((q) => (
                    <Button key={q} size="sm" onClick={() => { setHfQuery(q); void handleHfSearch(q); }}>{q}</Button>
                  ))}
                </div>
              }
            >
              {t("Anvil lists GGUF repositories on Hugging Face and checks each file's SHA-256 after download when Hugging Face lists one (it does for model files).")}
            </EmptyState>
          )}
        </div>
      )}

      {planning && selectedPath && ggufInfo && !selectedIncomplete && (
        <MemoryPlanner path={selectedPath} context={context} cache={kvCache} trained={ggufInfo.context_length}
          onClose={() => setPlanning(false)}
          onChoose={(size, cache) => { setContext(size); setKvCache(cache); setPlanning(false); }} />
      )}
      {removing && <RemoveModel file={removing} onClose={() => setRemoving(null)} onRemoved={afterRemove} />}
      {moving && <MoveModel file={moving} disks={disks} libraryDir={libraryDir} onClose={() => setMoving(null)} onMoved={afterMove} />}
      {hfOpen && <HfSignIn onClose={() => setHfOpen(false)} onSignedIn={() => { setHfOpen(false); void hf.reload(); }} />}
      {confirm && <DownloadConfirm warning={confirm.warning} onCancel={() => { ++askSeq.current; setConfirm(null); }} onConfirm={confirm.go} onSmaller={confirm.smaller} />}
    </div>
  );
}
