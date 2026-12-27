import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, ENGINE_NAMES, modelBytes, storageApi, type EngineKind, type StorageAdviceItem } from "../lib/api";
import SharedStorage from "../components/SharedStorage";
import FitDetails from "../components/library/FitDetails";
import DownloadsPanel from "../components/library/DownloadsPanel";
import AdoptFolders from "../components/library/AdoptFolders";
import MlxLibrary from "../components/library/MlxLibrary";
import MemoryPlanner from "../components/library/MemoryPlanner";
import LibraryBrowser from "../components/library/LibraryBrowser";
import MoveModel from "../components/library/MoveModel";
import RemoveModel from "../components/library/RemoveModel";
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

const TIER: Record<SuggestedEntry["model"]["tier"], string> = { starter: "Starter", workstation: "Workstation", large: "Large" };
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
  const [partsNote, setPartsNote] = useState<string | null>(null);

  // Hugging Face state
  const [hfQuery, setHfQuery] = useState("");
  const [hfModels, setHfModels] = useState<HfModel[]>([]);
  const [hfFiles, setHfFiles] = useState<HfFile[]>([]);
  const [selectedRepo, setSelectedRepo] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  // Unfinished downloads in the persisted queue, as `repo/path`: the "Downloading" badges follow
  // the queue, so they clear when a download finishes, fails or is cancelled.
  const [inFlight, setInFlight] = useState<Set<string>>(new Set());
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // Download the repository's vision projector with a model (on by default).
  const [includeVision, setIncludeVision] = useState(true);
  const [repoGated, setRepoGated] = useState(false);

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
        setLibraryDir(`${info.home}${info.home.includes("\\") ? "\\" : "/"}models`);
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

  // Fast clicks and context edits: only the latest request may fill the panel.
  const selectSeq = useRef(0);
  const fitSeq = useRef(0);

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

  const handleSelectFile = async (path: string) => {
    const seq = ++selectSeq.current;
    setSelection(seq);
    setSelectedPath(path);
    setHfInfo(null);
    const repo = files.find((f) => f.path === path)?.repo;
    if (repo) {
      api.hfModelInfo(repo).catch(() => null).then((info) => {
        if (selectSeq.current === seq) setHfInfo(info);
      });
    }
    setGgufInfo(undefined);
    if (path !== selectedPath) setFitEstimate(null);
    setExposeResult(null);
    setPartsNote(null);
    setMoveNote(null);
    try {
      const info = await api.ggufInfo(path);
      if (selectSeq.current === seq) setGgufInfo(info);
    } catch {
      if (selectSeq.current === seq) setGgufInfo(null);
    }
  };

  const handleFitEstimateChange = async () => {
    const seq = ++fitSeq.current;
    setFitEstimate(null);
    if (!selectedPath || !validContext) return;
    try {
      const est = await api.fitEstimate(selectedPath, context, kvCache);
      if (fitSeq.current === seq) setFitEstimate(est ?? null);
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    handleFitEstimateChange();
  }, [context, kvCache, selectedPath]); // eslint-disable-line react-hooks/exhaustive-deps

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
    setSearching(true);
    try {
      const models = await api.hfSearch(query);
      setHfModels(models);
    } catch (e) {
      setDownloadError(`Search failed: ${errorText(e)}`);
    } finally {
      setSearching(false);
    }
  };

  const handleHfModelClick = async (id: string, repo: string) => {
    setSelectedRepo(repo);
    setRepoGated(false);
    // Gated repos refuse downloads without a Hugging Face sign-in, which Anvil does not have.
    api.hfModelInfo(id).then((i) => setRepoGated(!!i?.gated)).catch(() => {});
    try {
      const repoFiles = await api.hfFiles(id);
      setHfFiles(repoFiles);
    } catch (e) {
      console.error(e);
    }
  };

  const handleDownload = async (repo: string, file: HfFile, optional = false) => {
    const { path, sha256, size } = file;
    setDownloadError(null);
    try {
      // Queued downloads persist, resume after a restart and check disk space first (#12).
      await api.downloadEnqueue({ repo, path, sha256, size });
      setInFlight((prev) => new Set(prev).add(`${repo}/${path}`));
    } catch (e) {
      // A projector or part already in the library or the queue is fine.
      if (optional && /already in the (library|download queue)/.test(errorText(e))) return;
      setDownloadError(`Could not start download of ${path}: ${errorText(e)}`);
    }
  };

  /** Every file of a model (all split parts), then the repository's vision projector when
   *  "Include vision" is on (read from Hugging Face when the caller has no file list). */
  const downloadModel = async (repo: string, files: HfFile[], repoFiles?: HfFile[]) => {
    for (const f of files) await handleDownload(repo, f);
    if (!includeVision) return;
    const list = repoFiles ?? (await api.hfFiles(repo).catch(() => [] as HfFile[]));
    const proj = projectorOf(list ?? []);
    if (proj) await handleDownload(repo, proj, true);
  };

  /** Download, or first ask when the model spills to RAM, cannot run here, or does not fit on the
   *  disk. Without a list of the repository's quants (a suggested model), the list is read from
   *  Hugging Face to offer a smaller one. */
  const askDownload = (d: { repo: string; files: HfFile[]; name: string; bytes: number; fit: FitLabel | null; quants?: RepoQuant[]; repoFiles?: HfFile[] }) => {
    const check = (quants: RepoQuant[]) => downloadWarning({ name: d.name, bytes: d.bytes, fit: d.fit, budget, disk, others: quants });
    const first = check(d.quants ?? []);
    if (!first) {
      void downloadModel(d.repo, d.files, d.repoFiles);
      return;
    }
    const seq = ++askSeq.current;
    const show = (warning: DownloadWarning, quants: RepoQuant[]) => {
      const smaller = warning.smaller ? quants.find((q) => q.key === warning.smaller!.key) : undefined;
      setConfirm({
        warning,
        go: () => {
          setConfirm(null);
          void downloadModel(d.repo, d.files, d.repoFiles);
        },
        smaller: smaller
          ? () => {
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
  const selectedFile = files.find((f) => f.path === selectedPath) ?? null;
  const openInLibrary = (path: string) => {
    setRemoveNote(null);
    setActiveTab("library");
    void handleSelectFile(path);
  };
  const refreshButton = <Button size="sm" icon="refresh" loading={scanning} onClick={() => void refreshLibrary()}>Refresh library</Button>;
  const afterMove = (o: MoveOutcome) => {
    setMoving(null);
    const parts = [`Moved to ${o.new_path}.`];
    if (o.profiles_updated.length) parts.push(`${o.profiles_updated.length === 1 ? "Profile" : "Profiles"} ${o.profiles_updated.join(", ")} now ${o.profiles_updated.length === 1 ? "uses" : "use"} the new path.`);
    if (o.folder_added) parts.push("Its folder was added to your model folders.");
    if (o.left_behind.length) parts.push(`Could not remove the original ${o.left_behind.join(", ")}; delete it yourself to free the space.`);
    void refreshLibrary().then((updated) => {
      if (updated && o.new_path) void handleSelectFile(o.new_path).then(() => setMoveNote(parts.join(" ")));
    });
    setMoveNote(parts.join(" "));
  };
  const afterRemove = (o: RemoveOutcome) => {
    const name = removing?.file_name ?? "The model";
    setRemoving(null);
    setSelectedPath(null);
    const parts = [`Deleted ${name}: ${bytes(o.freed_bytes)} freed.`];
    if (o.failed.length) parts.push(`Could not delete ${o.failed.map(([p, why]) => `${p} (${why})`).join(", ")}.`);
    setRemoveNote(parts.join(" "));
    void refreshLibrary();
  };
  const quantFilter = downloadFilterQuant.trim().toLowerCase();
  selectRef.current = (path) => void handleSelectFile(path);
  const repoQuants = quantOptions(hfFiles, budget);
  // One row per whole model: a split model's parts download together.
  const shownQuants = repoQuants.filter((q) => !quantFilter || `${q.label} ${q.key}`.toLowerCase().includes(quantFilter));
  const repoProjector = projectorOf(hfFiles);
  const totalSize = filteredFiles.reduce((n, f) => n + modelBytes(f), 0);
  const incomplete = (f: LibraryFile | null) => !!f && !f.extra_shard && (f.shards ?? 1) < (f.shards_expected ?? 1);
  const selectedIncomplete = incomplete(selectedFile);

  /** Queue the parts of a split model that are missing on disk. */
  const downloadMissingParts = async (f: LibraryFile) => {
    if (!f.repo) return;
    setDownloadError(null);
    try {
      const onDisk = files.filter((x) => x.repo === f.repo).map((x) => x.file_name);
      const missing = missingParts(f.file_name, onDisk, await api.hfFiles(f.repo));
      if (missing.length === 0) {
        setPartsNote(`The missing parts are not listed in ${f.repo} any more.`);
        return;
      }
      for (const m of missing) await handleDownload(f.repo, m, true);
      setPartsNote(`Downloading ${missing.length} missing ${missing.length === 1 ? "part" : "parts"}; see the Downloads tab.`);
    } catch (e) {
      setPartsNote(errorText(e));
    }
  };

  return (
    <div className="page">
      <PageHeader
        title="Models"
        description={showGuidance ? "Choose a model, run it, then open Chat." : undefined}
        actions={
          <SegmentedControl<Tab>
            label="Models view"
            value={activeTab}
            onChange={setActiveTab}
            options={[
              { id: "library", label: "Library", icon: "models", count: filteredFiles.length },
              { id: "downloads", label: "Downloads", icon: "download" },
              { id: "storage", label: "Storage", icon: "disk" },
            ]}
          />
        }
      />

      {scanError && <Notice tone="error">Could not scan the library. {scanError}{filesLoaded && " Showing the last successful scan."}</Notice>}
      {activeTab === "storage" && (
        <div className="stack-lg">
          <div className="row">{refreshButton}</div>
          {files.length > 0 && disks.length > 0 && (
            <DiskUse files={files} disks={disks} onSelect={openInLibrary} />
          )}
          <StorageInventory files={files} onSelect={openInLibrary} />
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
                <h2>Library</h2>
                {filteredFiles.length > 0 && <span className="hint">{filteredFiles.length} {filteredFiles.length === 1 ? "model" : "models"}, {bytes(totalSize)} in weights</span>}
                <div className="actions">{refreshButton}</div>
              </div>
              {!filesLoaded && scanError ? null : !filesLoaded ? (
                <div className="model-list" role="status" aria-label="Scanning the library">
                  {[0, 1, 2].map((i) => <Skeleton key={i} height={62} />)}
                </div>
              ) : filteredFiles.length === 0 ? (
                <EmptyState
                  icon="models"
                  title="No models in your library"
                  action={
                    <>
                      <Button variant="primary" icon="sparkles" onClick={() => goTo("discover")}>Find a model</Button>
                      <Button icon="search" onClick={() => setActiveTab("downloads")}>Search Hugging Face</Button>
                    </>
                  }
                >
                  {files.some((f) => f.extra_shard) ? (
                    <>Found split files without a first part. <Button variant="ghost" size="sm" onClick={() => setActiveTab("storage")}>Review missing parts</Button></>
                  ) : "Discover estimates which models may fit this PC. Downloads appear here."}
                </EmptyState>
              ) : (
                <LibraryBrowser models={filteredFiles} disks={disks} budget={budget} selectedPath={selectedPath} onSelect={handleSelectFile} />
              )}
              <MlxLibrary />
            </section>

            <aside ref={detailsRef} tabIndex={-1} aria-label="Model details" className="library-details">
              {selectedPath ? (
                <Card>
                  <div className="card-head" style={{ alignItems: "flex-start" }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="cell-main" style={{ overflowWrap: "anywhere" }}>{selectedFile?.file_name ?? selectedPath}</div>
                      <div className="small muted">{selectedFile ? `${bytes(modelBytes(selectedFile))} on disk${selectedFile.shards && selectedFile.shards > 1 ? ` in ${selectedFile.shards} parts` : ""}` : ""}</div>
                    </div>
                    {!selectedIncomplete && <RunModelButton key={selectedPath} size="md" variant="primary" target={{ path: selectedPath, file_name: selectedFile?.file_name ?? null, name: null }} label={selectedFile?.file_name ?? selectedPath} />}
                  </div>
                  {selectedFile && selectedIncomplete && (
                    <div className="card-section">
                      <Notice tone="error">
                        Only {selectedFile.shards ?? 1} of {selectedFile.shards_expected} parts of this model are on disk, so it cannot load.
                        {selectedFile.repo ? " Download the missing parts to finish it." : " Download the missing parts from where this model came from."}
                      </Notice>
                      {selectedFile.repo && (
                        <Button icon="download" style={{ marginTop: 8 }} onClick={() => void downloadMissingParts(selectedFile)}>Download the missing parts</Button>
                      )}
                      {partsNote && <p className="small muted" style={{ marginTop: 6 }}>{partsNote}</p>}
                    </div>
                  )}

                  {!selectedIncomplete && (
                    <div className="run-summary" role="status">
                      {fitEstimate ? (
                        <span className={fitEstimate.verdict === "does_not_fit" ? "bad-text" : undefined}>
                          Estimated at {num(context)} tokens · {bytes(fitEstimate.total_bytes)} ·{" "}
                          {fitEstimate.verdict === "fits_vram" ? "Likely fits in GPU memory" : fitEstimate.verdict === "partial_offload" ? "May need slower CPU offload" : "Likely too large"}
                        </span>
                      ) : "Run checks your installed engines before you confirm."}
                    </div>
                  )}
                  <div className="card-foot" style={{ flexWrap: "wrap" }}>
                    <Button icon="link" onClick={handleExpose}>Add to LM Studio</Button>
                    {selectedFile && <Button icon="folder" onClick={() => setMoving(selectedFile)}>Move to another disk</Button>}
                    {selectedFile && <Button variant="ghost" icon="trash" onClick={() => setRemoving(selectedFile)}>Delete</Button>}
                    {exposeResult && (
                      <span className="small muted">
                        {exposeResult === "hardlink" && "Added as a hard link (no extra disk space)."}
                        {exposeResult === "symlink" && "Added as a symbolic link."}
                        {exposeResult === "copy" && "Copied."}
                        {exposeResult === "existing" && "Already there."}
                        {!["hardlink", "symlink", "copy", "existing"].includes(exposeResult) && <span style={{ color: "var(--bad)" }}>{exposeResult}</span>}
                      </span>
                    )}
                  </div>
                  {moveNote && <div className="card-section"><Notice tone="success">{moveNote}</Notice></div>}
                  <details className="card-section model-technical" open={isExpert}>
                    <summary>Model details and memory estimate</summary>
                    <p className="small muted">These settings change the estimate only. Run uses the engine’s launch settings.</p>
                    {ggufInfo ? (
                      <>
                        <div className="card-section">
                          <div className="fieldset-title">Header</div>
                          <div className="kv-grid">
                            <div className="kv"><div className="k">Architecture</div><div className="v">{ggufInfo.architecture ?? "unknown"}</div></div>
                            <div className="kv"><div className="k">Layers</div><div className="v">{ggufInfo.block_count ?? "n/a"}</div></div>
                            <div className="kv"><div className="k">Trained context</div><div className="v">{ggufInfo.context_length != null ? `${num(ggufInfo.context_length)} tokens` : "n/a"}</div></div>
                            <div className="kv"><div className="k">KV heads</div><div className="v">{ggufInfo.head_count_kv ?? "n/a"}</div></div>
                            <div className="kv"><div className="k">Experts</div><div className="v">{ggufInfo.expert_count ?? "none"}</div></div>
                            <div className="kv"><div className="k">Name</div><div className="v" title={ggufInfo.name ?? undefined}>{ggufInfo.name ?? "n/a"}</div></div>
                          </div>
                        </div>

                        <div className="card-section">
                          <div className="fieldset-title">VRAM fit <HelpTip term="fit" /></div>
                          <div className="form-2">
                            <label>
                              <span>Context <HelpTip term="context" /></span>
                              <input type="number" min={1} step={1} aria-invalid={!validContext} value={context || ""} onChange={(e) => setContext(Number(e.target.value))} />
                            </label>
                            <label>
                              <span>KV cache <HelpTip term="kv-cache-quant" /></span>
                              <select value={kvCache} onChange={(e) => setKvCache(e.target.value)}>
                                <option value="f16">f16</option>
                                <option value="q8_0">q8_0</option>
                                <option value="q4_0">q4_0</option>
                              </select>
                            </label>
                          </div>
                          <div className="chips" style={{ marginTop: 8 }} role="group" aria-label="Context presets">
                            {CONTEXT_PRESETS.map((c) => (
                              <Button key={c} size="sm" variant={context === c ? "primary" : "secondary"} aria-pressed={context === c} onClick={() => setContext(c)}>
                                {c / 1024}K
                              </Button>
                            ))}
                          </div>

                          {!validContext && <p className="small bad-text" role="alert">Enter a positive whole number of tokens.</p>}
                          {!!ggufInfo.context_length && context > ggufInfo.context_length && (
                            <p className="small bad-text">Above the trained context of {num(ggufInfo.context_length)} tokens. Check the model’s long-context support before running it.</p>
                          )}
                          {!selectedIncomplete && (
                            <Button size="sm" style={{ marginTop: 8 }} disabled={!validContext} onClick={() => setPlanning(true)}>
                              Compare contexts and caches
                            </Button>
                          )}

                          {fitEstimate && !selectedIncomplete && (
                            <div className="verdict" style={{ marginTop: 12 }}>
                              <div className="row" style={{ justifyContent: "space-between" }}>
                                {fitEstimate.verdict === "fits_vram" && <Badge tone="ok" dot>Fits in VRAM</Badge>}
                                {fitEstimate.verdict === "partial_offload" && (
                                  <Badge tone="warn" dot>Needs partial offload ({pct(fitEstimate.gpu_fraction)} on GPU)</Badge>
                                )}
                                {fitEstimate.verdict === "does_not_fit" && <Badge tone="bad" dot>Does not fit</Badge>}
                                <span className="small muted num" title="An estimate from the GGUF header and this PC's memory">Total: about {bytes(fitEstimate.total_bytes)} (estimate)</span>
                              </div>
                              <ProgressBar
                                label="Share of the model on the GPU"
                                value={fitEstimate.gpu_fraction}
                                tone={fitEstimate.verdict === "fits_vram" ? "ok" : fitEstimate.verdict === "partial_offload" ? "warn" : "bad"}
                              />
                              <FitDetails estimate={fitEstimate} info={ggufInfo} />
                            </div>
                          )}
                        </div>
                      </>
                    ) : ggufInfo === null ? (
                      <p className="small muted">Could not read the model header. Check the file or select it again.</p>
                    ) : (
                      <div className="card-section stack" role="status" aria-label="Loading model info">
                        <span className="sr-only">Loading model info...</span>
                        <Skeleton height={48} />
                        <Skeleton width="70%" />
                        <Skeleton width="50%" />
                      </div>
                    )}
                    {selectedFile?.also_at && selectedFile.also_at.length > 0 && (
                      <div className="small muted" style={{ overflowWrap: "anywhere" }} title={selectedFile.also_at.join("\n")}>
                        Also at {selectedFile.also_at.join(", ")} (the same file, linked; it takes no extra space)
                      </div>
                    )}
                    {hfInfo && (
                      <div className="card-section small">
                        <div className="fieldset-title">Hugging Face</div>
                        <p>
                          <a href={`https://huggingface.co/${hfInfo.id}`} target="_blank" rel="noreferrer">{hfInfo.id}</a>
                          {hfInfo.gated && <> <Badge tone="warn">Gated</Badge></>}
                        </p>
                        <p className="muted" style={{ marginTop: 4 }}>
                          License {hfInfo.license ?? "not stated"} · {num(hfInfo.downloads)} downloads · {hfInfo.likes} likes
                        </p>
                        {hfInfo.base_model && <p className="muted" style={{ marginTop: 2 }}>Base model: {hfInfo.base_model}</p>}
                      </div>
                    )}
                  </details>
                </Card>
              ) : (
                <>
                  {removeNote && <Notice tone="success">{removeNote}</Notice>}
                  <EmptyState icon="file" title="Select a model">
                    Choose a file from the library. Run checks for a compatible engine before you confirm.
                  </EmptyState>
                </>
              )}
            </aside>
          </div>

          <section className="section">
            <div className="section-head">
              <h2>Suggested models</h2>
              <span className="hint">Picked for this PC's GPU</span>
              <div className="actions"><Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => goTo("discover")}>More on Discover</Button></div>
            </div>
            {suggestedError && <Notice tone="error">{suggestedError}</Notice>}
            {!suggestedError && suggestedModels.length === 0 && (
              <EmptyState icon="sparkles" title="No suggestions for this PC">
                Suggestions appear once hardware info is available and the catalog has entries.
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
                        <h3>{entry.model.name}</h3>
                        <div className="small muted">{entry.model.params} · {TIER[entry.model.tier]}</div>
                      </div>
                      <p className="summary">{entry.model.summary}</p>
                      <div className="model-card-specs">
                        <Chip accent>{entry.model.quant}</Chip>
                        <span className="fig">{bytes(entry.model.bytes)}</span>
                        <span className="small subtle">{entry.model.engines.map((k) => ENGINE_NAMES[k as EngineKind] ?? k).join(", ")}</span>
                      </div>
                      <div className="model-card-fit"><Badge tone={fit.tone} dot>{fit.text}</Badge></div>
                      <div className="model-card-actions">
                        {entry.downloaded ? (
                          <>
                            <Badge tone="ok">Downloaded</Badge>
                            <RunModelButton target={{ path: null, file_name: entry.model.file, name: null }} label={entry.model.name} />
                          </>
                        ) : (
                          <Button
                            size="sm"
                            icon="download"
                            loading={downloading}
                            aria-label={`Download ${entry.model.name}`}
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
                            Download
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
                aria-label="Search Hugging Face"
                placeholder="Search Hugging Face for GGUF models"
                value={hfQuery}
                onChange={(e) => setHfQuery(e.target.value)}
              />
            </div>
            <Button type="submit" variant="primary" loading={searching}>Search</Button>
          </form>

          <DownloadsPanel onDone={() => void refreshLibrary()} />

          {hfModels.length > 0 && (
            <section>
              <div className="section-head">
                <h2>Repositories</h2>
                <span className="hint">{hfModels.length} found</span>
              </div>
              <div className="grid-cards">
                {hfModels.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`card interactive hf-card${selectedRepo === m.id ? " selected" : ""}`}
                    aria-pressed={selectedRepo === m.id}
                    onClick={() => handleHfModelClick(m.id, m.id)}
                  >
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

          {selectedRepo && hfFiles.length > 0 && (
            <section>
              <div className="section-head">
                <h2>Models in {selectedRepo}</h2>
                <div className="actions">
                  {repoProjector && (
                    <label className="row small" style={{ gap: 6 }}>
                      <input type="checkbox" checked={includeVision} onChange={(e) => setIncludeVision(e.target.checked)} />
                      Include vision (+{bytes(repoProjector.size)})
                    </label>
                  )}
                  <input
                    type="text"
                    aria-label="Quant filter"
                    placeholder="Filter by quant, such as Q4"
                    value={downloadFilterQuant}
                    onChange={(e) => setDownloadFilterQuant(e.target.value)}
                    style={{ width: 220 }}
                  />
                </div>
              </div>
              {repoGated && (
                <Notice tone="warn">
                  This repository is gated: Hugging Face asks you to accept its license first, and Anvil does not sign in to Hugging Face yet, so downloads from it fail. Accept the license and download it on <a href={`https://huggingface.co/${selectedRepo}`} target="_blank" rel="noreferrer">huggingface.co</a>, then add its folder on the Storage tab.
                </Notice>
              )}
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      <th>File</th>
                      <th>Quant</th>
                      <th className="num">Size</th>
                      <th>On this PC</th>
                      <th><span className="sr-only">Action</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownQuants.map((q) => {
                      const first = q.files[0];
                      const fit = budget ? FIT_BADGE[q.fit] : null;
                      const downloading = q.files.some((f) => inFlight.has(`${selectedRepo}/${f.path}`));
                      return (
                      <tr key={q.key}>
                        <td title={q.files.map((f) => f.path).join("\n")}>
                          <div className="cell-flex">
                            <Icon name="file" size={15} />
                            <span className="truncate">{first.path}</span>
                            {q.files.length > 1 && <Chip>{q.files.length} parts</Chip>}
                          </div>
                        </td>
                        <td>{first.quant ? <Chip accent>{first.quant}</Chip> : <span className="muted">unknown</span>}</td>
                        <td className="num">{bytes(q.bytes)}</td>
                        <td>
                          {fit ? <Badge tone={fit.tone} dot>{fit.text}</Badge> : <span className="muted">unknown</span>}
                        </td>
                        <td className="actions">
                          {downloading ? (
                            <Badge tone="accent" dot>Downloading</Badge>
                          ) : repoGated ? (
                            <span className="small muted">Gated</span>
                          ) : (
                            <Button
                              size="sm"
                              icon="download"
                              aria-label={`Download ${first.path}`}
                              onClick={() => askDownload({ repo: selectedRepo, files: q.files, name: first.path.split("/").pop() ?? first.path, bytes: q.bytes, fit: budget ? q.fit : null, quants: repoQuants, repoFiles: hfFiles })}
                            >
                              Download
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
                <p className="muted" style={{ marginTop: 10 }}>No GGUF files match. Clear the filter or try another repository.</p>
              )}
            </section>
          )}

          {hfModels.length === 0 && selectedRepo === null && (
            <EmptyState
              icon="search"
              title="Search for a model"
              action={
                <div className="chips" style={{ justifyContent: "center" }}>
                  {SEARCH_IDEAS.map((q) => (
                    <Button key={q} size="sm" onClick={() => { setHfQuery(q); void handleHfSearch(q); }}>{q}</Button>
                  ))}
                </div>
              }
            >
              Anvil lists GGUF repositories on Hugging Face and checks each file's SHA-256 after download when Hugging Face lists one (it does for model files).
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
      {confirm && <DownloadConfirm warning={confirm.warning} onCancel={() => setConfirm(null)} onConfirm={confirm.go} onSmaller={confirm.smaller} />}
    </div>
  );
}
