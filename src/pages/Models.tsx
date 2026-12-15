import { useEffect, useRef, useState } from "react";
import { api, ENGINE_NAMES, modelBytes, storageApi, type EngineKind, type StorageAdviceItem } from "../lib/api";
import SharedStorage from "../components/SharedStorage";
import FitDetails from "../components/library/FitDetails";
import DownloadsPanel from "../components/library/DownloadsPanel";
import AdoptFolders from "../components/library/AdoptFolders";
import MlxLibrary from "../components/library/MlxLibrary";
import type { HfModelInfo, FitEstimate, GgufInfo, JobDoneEvent, JobProgressEvent, LibraryFile, SuggestedEntry, HfModel, HfFile, FitLabel } from "../lib/api";
import { bytes, errorText, pct, quantOf } from "../lib/format";
import { Tip } from "../components/Tip";
import { tipSlug } from "../lib/tips";
import { useExperience } from "../lib/experience";
import { Badge, Button, Card, Chip, EmptyState, Icon, Notice, PageHeader, ProgressBar, SegmentedControl, Skeleton, TableWrap, type Tone } from "../components/ui";
import { HelpTip } from "../components/help/HelpTip";
import RunModelButton from "../components/engines/RunModelButton";
import DownloadConfirm from "../components/library/DownloadConfirm";
import { budgetOf, diskFor, downloadWarning, quantFor, quantOptions, type Budget, type DownloadWarning, type RepoQuant } from "../components/library/downloadCheck";
import type { Disk } from "../lib/api";
import { INTENT_EVENT, takeIntent } from "../lib/intents";
import { useGoTo } from "../lib/nav";

type DownloadJob = { job: number; repo: string; file: string; downloaded: number; total: number | null };
type Tab = "library" | "downloads" | "storage";

const FIT: Record<FitLabel, { tone: Tone; text: string }> = {
  fits: { tone: "ok", text: "Fits your GPU" },
  tight: { tone: "warn", text: "Tight fit" },
  offload: { tone: "warn", text: "Needs RAM offload" },
  too_big: { tone: "bad", text: "Too big for this PC" },
};

const TIER: Record<SuggestedEntry["model"]["tier"], string> = { starter: "Starter", workstation: "Workstation", large: "Large" };
const CONTEXT_PRESETS = [8192, 32768, 131072];
const SEARCH_IDEAS = ["Qwen3.6", "Gemma 3", "Llama 3.1", "Mistral Small"];

export default function Models() {
  const [files, setFiles] = useState<LibraryFile[]>([]);
  const [filesLoaded, setFilesLoaded] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [ggufInfo, setGgufInfo] = useState<GgufInfo | null>(null);
  const [fitEstimate, setFitEstimate] = useState<FitEstimate | null>(null);
  const [context, setContext] = useState(32768);
  const [kvCache, setKvCache] = useState("f16");
  const [exposeResult, setExposeResult] = useState<string | null>(null);

  // Hugging Face state
  const [hfQuery, setHfQuery] = useState("");
  const [hfModels, setHfModels] = useState<HfModel[]>([]);
  const [hfFiles, setHfFiles] = useState<HfFile[]>([]);
  const [selectedRepo, setSelectedRepo] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  // Download progress: several jobs at once. Total is null until the backend reports it.
  const [downloadJobs, setDownloadJobs] = useState<DownloadJob[]>([]);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // Ref mirror so the job-done listener (registered once) can read current jobs.
  const downloadJobsRef = useRef<DownloadJob[]>([]);
  useEffect(() => { downloadJobsRef.current = downloadJobs; }, [downloadJobs]);

  const [suggestedModels, setSuggestedModels] = useState<SuggestedEntry[]>([]);
  const [suggestedError, setSuggestedError] = useState<string | null>(null);

  // What this PC can hold and where downloads land, for the check before a download.
  const [budget, setBudget] = useState<Budget | null>(null);
  const [disk, setDisk] = useState<Disk | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([api.hardware(), api.appInfo()])
      .then(([hw, info]) => {
        if (!live) return;
        setBudget(budgetOf(hw));
        setDisk(diskFor(hw.disks, `${info.home}/models`));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const [confirm, setConfirm] = useState<{ warning: DownloadWarning; go: () => void; smaller?: () => void } | null>(null);
  const askSeq = useRef(0);

  const [activeTab, setActiveTab] = useState<Tab>("library");
  const { showGuidance } = useExperience();
  const [downloadFilterQuant, setDownloadFilterQuant] = useState("");
  // Warns when downloads land on a hard drive or a clearly slower drive (Hardware, Storage).
  const [storageHint, setStorageHint] = useState<StorageAdviceItem | null>(null);
  useEffect(() => {
    storageApi.hint().then(setStorageHint).catch(() => setStorageHint(null));
  }, []);

  useEffect(() => {
    api.libraryScan().then(setFiles).catch((e) => console.error(e)).finally(() => setFilesLoaded(true));
  }, []);

  // Subscribe to job progress/done once
  useEffect(() => {
    let unsubProgress: (() => void) | null = null;
    let unsubDone: (() => void) | null = null;
    let disposed = false;

    api.onJobProgress((e: JobProgressEvent<{ downloaded?: number; total?: number }>) => {
      if (e.kind === "download" && e.data.downloaded !== undefined) {
        setDownloadJobs((prev) => {
          const existing = prev.find((j) => j.job === e.job);
          if (existing) {
            return prev.map((j) => j.job === e.job ? { ...j, downloaded: e.data.downloaded!, total: e.data.total ?? j.total } : j);
          }
          // New job; repo/file stay empty until a later progress or done event fills them in.
          return [...prev, { job: e.job, repo: "", file: "", downloaded: e.data.downloaded!, total: e.data.total ?? null }];
        });
      }
    }).then((fn) => { if (disposed) fn(); else unsubProgress = fn; });

    api.onJobDone((e: JobDoneEvent) => {
      if (e.kind === "download" && e.ok) {
        setDownloadJobs((prev) => prev.filter((j) => j.job !== e.job));
        // Rescan library after finished download
        api.libraryScan().then(setFiles).catch(() => {});
      } else if (e.kind === "download" && !e.ok) {
        setDownloadJobs((prev) => prev.filter((j) => j.job !== e.job));
        const failed = downloadJobsRef.current.find((j) => j.job === e.job);
        setDownloadError(`Download failed${failed?.file ? ` (${failed.file})` : ""}: ${e.message || "unknown error"}`);
      }
    }).then((fn) => { if (disposed) fn(); else unsubDone = fn; });

    return () => {
      disposed = true;
      unsubProgress?.();
      unsubDone?.();
    };
  }, []);

  useEffect(() => {
    api.suggestedModels()
      .then(setSuggestedModels)
      .catch((e) => setSuggestedError(errorText(e)));
  }, []);

  const [hfInfo, setHfInfo] = useState<HfModelInfo | null>(null);

  // `select:<path>` (a finished download's "Run it" toast): open that file, where Run loads it.
  const goTo = useGoTo();
  const selectRef = useRef<(path: string) => void>(() => {});
  useEffect(() => {
    const go = () => {
      const intent = takeIntent("models");
      if (!intent?.startsWith("select:")) return;
      setActiveTab("library");
      api.libraryScan().then(setFiles).catch(() => {});
      selectRef.current(intent.slice("select:".length));
    };
    go();
    window.addEventListener(INTENT_EVENT, go);
    return () => window.removeEventListener(INTENT_EVENT, go);
  }, []);

  const handleSelectFile = async (path: string) => {
    setSelectedPath(path);
    setHfInfo(null);
    const repo = files.find((f) => f.path === path)?.repo;
    if (repo) {
      api.hfModelInfo(repo).then(setHfInfo).catch(() => setHfInfo(null));
    }
    setGgufInfo(null);
    setFitEstimate(null);
    setExposeResult(null);
    try {
      const info = await api.ggufInfo(path);
      setGgufInfo(info);
    } catch (e) {
      console.error(e);
    }
  };

  const handleFitEstimateChange = async () => {
    if (!selectedPath) return;
    try {
      const est = await api.fitEstimate(selectedPath, context, kvCache);
      setFitEstimate(est ?? null);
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
    try {
      const repoFiles = await api.hfFiles(id);
      setHfFiles(repoFiles);
    } catch (e) {
      console.error(e);
    }
  };

  const handleDownload = async (repo: string, fileOrPath: HfFile | string, knownSize?: number) => {
    const path = typeof fileOrPath === "string" ? fileOrPath : fileOrPath.path;
    const sha256 = typeof fileOrPath === "string" ? null : fileOrPath.sha256;
    const size = typeof fileOrPath === "string" ? (knownSize ?? null) : fileOrPath.size;
    setDownloadError(null);
    try {
      // Queued downloads persist, resume after a restart and check disk space first (#12).
      await api.downloadEnqueue({ repo, path, sha256, size });
      setDownloadJobs((prev) => [...prev, { job: 0, repo, file: path, downloaded: 0, total: size }]);
    } catch (e) {
      setDownloadError(`Could not start download of ${path}: ${errorText(e)}`);
    }
  };

  /** Download, or first ask when the model spills to RAM, cannot run here, or does not fit on the
   *  disk. Without a list of the repository's quants (a suggested model), the list is read from
   *  Hugging Face to offer a smaller one. */
  const askDownload = (d: { repo: string; file: HfFile; name: string; bytes: number; fit: FitLabel | null; quants?: RepoQuant[] }) => {
    const check = (quants: RepoQuant[]) => downloadWarning({ name: d.name, bytes: d.bytes, fit: d.fit, budget, disk, others: quants });
    const first = check(d.quants ?? []);
    if (!first) {
      void handleDownload(d.repo, d.file);
      return;
    }
    const seq = ++askSeq.current;
    const show = (warning: DownloadWarning, quants: RepoQuant[]) => {
      const smaller = warning.smaller ? quants.find((q) => q.key === warning.smaller!.key) : undefined;
      setConfirm({
        warning,
        go: () => {
          setConfirm(null);
          void handleDownload(d.repo, d.file);
        },
        smaller: smaller
          ? () => {
              setConfirm(null);
              void (async () => {
                for (const f of smaller.files) await handleDownload(d.repo, f);
              })();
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
        .catch(() => {});
    }
  };

  const filteredFiles = files.filter((f) => !f.mmproj && !f.extra_shard);
  const selectedFile = files.find((f) => f.path === selectedPath) ?? null;
  const quantFilter = downloadFilterQuant.trim().toLowerCase();
  selectRef.current = (path) => void handleSelectFile(path);
  const repoQuants = quantOptions(hfFiles, budget);
  const ggufFiles = hfFiles
    .filter((f) => f.path.endsWith(".gguf"))
    .filter((f) => !quantFilter || (f.quant ?? f.path).toLowerCase().includes(quantFilter));
  const totalSize = filteredFiles.reduce((n, f) => n + modelBytes(f), 0);

  return (
    <div className="page">
      <PageHeader
        title="Models"
        description={showGuidance ? "One library for every engine. Read GGUF headers, check the VRAM fit at your context, and download from Hugging Face." : undefined}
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

      {activeTab === "storage" && (
        <div className="stack-lg">
          <AdoptFolders onAdopted={() => api.libraryScan().then(setFiles).catch(() => {})} />
          <SharedStorage />
        </div>
      )}

      {/* ═══════════ LIBRARY ═══════════ */}
      {activeTab === "library" && (
        <>
          <div className="split">
            <section>
              <div className="section-head">
                <h2>Library</h2>
                {filteredFiles.length > 0 && <span className="hint">{filteredFiles.length} {filteredFiles.length === 1 ? "file" : "files"}, {bytes(totalSize)} total</span>}
              </div>
              {!filesLoaded ? (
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
                  Discover lists models that fit this PC, with one-click downloads. Downloads land here.
                </EmptyState>
              ) : (
                <div className="model-list">
                  {filteredFiles.map((f) => {
                    const quant = quantOf(f.file_name);
                    return (
                      <button
                        key={f.path}
                        type="button"
                        className="model-row"
                        aria-pressed={selectedPath === f.path}
                        onClick={() => handleSelectFile(f.path)}
                      >
                        <span className="info">
                          <span className="name">{f.file_name}</span>
                          <span className="repo">{f.repo ?? f.root}</span>
                        </span>
                        {quant && <Chip accent>{quant}</Chip>}
                        <span className="size" title={f.shards && f.shards > 1 ? `${f.shards} parts` : undefined}>{bytes(modelBytes(f))}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              <MlxLibrary />
            </section>

            <aside className="sticky-panel" aria-label="Model details">
              {selectedPath ? (
                <Card>
                  <div className="card-head" style={{ alignItems: "flex-start" }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="cell-main" style={{ overflowWrap: "anywhere" }}>{selectedFile?.file_name ?? selectedPath}</div>
                      <div className="small muted">{selectedFile ? `${bytes(modelBytes(selectedFile))} on disk${selectedFile.shards && selectedFile.shards > 1 ? ` in ${selectedFile.shards} parts` : ""}` : ""}</div>
                    </div>
                  </div>

                  {ggufInfo ? (
                    <>
                      <div className="card-section">
                        <div className="fieldset-title">Header</div>
                        <div className="kv-grid">
                          <div className="kv"><div className="k">Architecture</div><div className="v">{ggufInfo.architecture ?? "unknown"}</div></div>
                          <div className="kv"><div className="k">Layers</div><div className="v">{ggufInfo.block_count ?? "n/a"}</div></div>
                          <div className="kv"><div className="k">Trained context</div><div className="v">{ggufInfo.context_length != null ? `${ggufInfo.context_length.toLocaleString("en-US")} tokens` : "n/a"}</div></div>
                          <div className="kv"><div className="k">KV heads</div><div className="v">{ggufInfo.head_count_kv ?? "n/a"}</div></div>
                          <div className="kv"><div className="k">Experts</div><div className="v">{ggufInfo.expert_count ?? "none"}</div></div>
                          <div className="kv"><div className="k">Name</div><div className="v" title={ggufInfo.name ?? undefined}>{ggufInfo.name ?? "n/a"}</div></div>
                        </div>
                      </div>

                      {hfInfo && (
                        <div className="card-section small">
                          <div className="fieldset-title">Hugging Face</div>
                          <p>
                            <a href={`https://huggingface.co/${hfInfo.id}`} target="_blank" rel="noreferrer">{hfInfo.id}</a>
                            {hfInfo.gated && <> <Badge tone="warn">Gated</Badge></>}
                          </p>
                          <p className="muted" style={{ marginTop: 4 }}>
                            License {hfInfo.license ?? "not stated"} · {hfInfo.downloads.toLocaleString("en-US")} downloads · {hfInfo.likes} likes
                          </p>
                          {hfInfo.base_model && <p className="muted" style={{ marginTop: 2 }}>Base model: {hfInfo.base_model}</p>}
                        </div>
                      )}

                      <div className="card-section">
                        <div className="fieldset-title">VRAM fit <HelpTip term="fit" /></div>
                        <div className="form-2">
                          <label>
                            <span>Context <HelpTip term="context" /></span>
                            <input type="number" value={context} onChange={(e) => setContext(Number(e.target.value))} />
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

                        {fitEstimate && (
                          <div className="verdict" style={{ marginTop: 12 }}>
                            <div className="row" style={{ justifyContent: "space-between" }}>
                              {fitEstimate.verdict === "fits_vram" && <Badge tone="ok" dot>Fits in VRAM</Badge>}
                              {fitEstimate.verdict === "partial_offload" && (
                                <Badge tone="warn" dot>Needs partial offload ({pct(fitEstimate.gpu_fraction)} on GPU)</Badge>
                              )}
                              {fitEstimate.verdict === "does_not_fit" && <Badge tone="bad" dot>Does not fit</Badge>}
                              <span className="small muted num">Total: {bytes(fitEstimate.total_bytes)}</span>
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
                  ) : (
                    <div className="card-section stack" role="status" aria-label="Loading model info">
                      <span className="sr-only">Loading model info...</span>
                      <Skeleton height={48} />
                      <Skeleton width="70%" />
                      <Skeleton width="50%" />
                    </div>
                  )}

                  <div className="card-foot" style={{ flexWrap: "wrap" }}>
                    <RunModelButton size="md" target={{ path: selectedPath, file_name: selectedFile?.file_name ?? null, name: null }} label={selectedFile?.file_name ?? selectedPath} />
                    <Button icon="link" onClick={handleExpose}>Add to LM Studio</Button>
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
                </Card>
              ) : (
                <EmptyState icon="file" title="Select a model">
                  Pick a file to read its header, see Hugging Face details and check the VRAM fit at your context.
                </EmptyState>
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
                  const fit = FIT[entry.fit];
                  const downloading = downloadJobs.some((j) => j.file === entry.model.file);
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
                                file: { path: entry.model.file, size: entry.model.bytes, sha256: null, quant: entry.model.quant },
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

          <DownloadsPanel onDone={() => api.libraryScan().then(setFiles).catch(() => {})} />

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
                      <span><Icon name="download" size={13} />{m.downloads.toLocaleString("en-US")}</span>
                      <span><Icon name="heart" size={13} />{m.likes.toLocaleString("en-US")}</span>
                      {m.last_modified && <span><Icon name="clock" size={13} />{m.last_modified.slice(0, 10)}</span>}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {selectedRepo && hfFiles.length > 0 && (
            <section>
              <div className="section-head">
                <h2>Files in {selectedRepo}</h2>
                <div className="actions">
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
                    {ggufFiles.map((f) => {
                      const whole = quantFor(repoQuants, f.path);
                      const fit = budget && whole ? FIT[whole.fit] : null;
                      return (
                      <tr key={f.path}>
                        <td title={f.path}>
                          <div className="cell-flex">
                            <Icon name="file" size={15} />
                            <span className="truncate">{f.path}</span>
                          </div>
                        </td>
                        <td>{f.quant ? <Chip accent>{f.quant}</Chip> : <span className="muted">unknown</span>}</td>
                        <td className="num">{bytes(f.size)}</td>
                        <td title={whole && whole.files.length > 1 ? `${bytes(whole.bytes)} in ${whole.files.length} files` : undefined}>
                          {fit ? <Badge tone={fit.tone} dot>{fit.text}</Badge> : <span className="muted">unknown</span>}
                        </td>
                        <td className="actions">
                          {downloadJobs.some((j) => j.file === f.path) ? (
                            <Badge tone="accent" dot>Downloading</Badge>
                          ) : (
                            <Button
                              size="sm"
                              icon="download"
                              aria-label={`Download ${f.path}`}
                              onClick={() => askDownload({ repo: selectedRepo, file: f, name: f.path.split("/").pop() ?? f.path, bytes: whole?.bytes ?? f.size, fit: whole && budget ? whole.fit : null, quants: repoQuants })}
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
              {ggufFiles.length === 0 && (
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
              Anvil lists GGUF repositories on Hugging Face and checks every file's SHA-256 after download.
            </EmptyState>
          )}
        </div>
      )}

      {confirm && <DownloadConfirm warning={confirm.warning} onCancel={() => setConfirm(null)} onConfirm={confirm.go} onSmaller={confirm.smaller} />}
    </div>
  );
}
