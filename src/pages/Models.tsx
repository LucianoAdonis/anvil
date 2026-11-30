import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import SharedStorage from "../components/SharedStorage";
import FitDetails from "../components/library/FitDetails";
import type { HfModelInfo, FitEstimate, GgufInfo, JobDoneEvent, JobProgressEvent, LibraryFile, SuggestedEntry, HfModel, HfFile } from "../lib/api";
import { bytes, errorText, pct } from "../lib/format";

type DownloadJob = { job: number; repo: string; file: string; downloaded: number; total: number | null };

export default function Models() {
  const [files, setFiles] = useState<LibraryFile[]>([]);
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

  // Download progress state: track multiple jobs. Total is null until the backend reports it.
  const [downloadJobs, setDownloadJobs] = useState<DownloadJob[]>([]);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // Ref mirror so the job-done listener (registered once) can read current jobs.
  const downloadJobsRef = useRef<DownloadJob[]>([]);
  useEffect(() => { downloadJobsRef.current = downloadJobs; }, [downloadJobs]);

  // Suggested models state
  const [suggestedModels, setSuggestedModels] = useState<SuggestedEntry[]>([]);
  const [suggestedError, setSuggestedError] = useState<string | null>(null);

  // Downloads page state (Feature 1: Model Download Manager)
  type Tab = "library" | "downloads" | "storage";
  const [activeTab, setActiveTab] = useState<Tab>("library");

  // Filter state for downloads tab
  const [downloadFilterQuant, setDownloadFilterQuant] = useState("");

  useEffect(() => {
    api.libraryScan().then(setFiles).catch((e) => console.error(e));
  }, []);

  // Subscribe to job progress/done once
  useEffect(() => {
    let unsubProgress: (() => void) | null = null;
    let unsubDone: (() => void) | null = null;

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
    }).then((fn) => { unsubProgress = fn; });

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
    }).then((fn) => { unsubDone = fn; });

    return () => {
      unsubProgress?.();
      unsubDone?.();
    };
  }, []);

  // Load suggested models on mount
  useEffect(() => {
    api.suggestedModels()
      .then(setSuggestedModels)
      .catch((e) => setSuggestedError(errorText(e)));
  }, []);

  const [hfInfo, setHfInfo] = useState<HfModelInfo | null>(null);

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

  // ─── Hugging Face search & download ──────────────────────────────

  const handleHfSearch = async (query: string) => {
    if (!query.trim()) return;
    try {
      const models = await api.hfSearch(query);
      setHfModels(models);
    } catch (e) {
      console.error(e);
    }
  };

  const handleHfModelClick = async (id: string, repo: string) => {
    setSelectedRepo(repo);
    try {
      const files = await api.hfFiles(id);
      setHfFiles(files);
    } catch (e) {
      console.error(e);
    }
  };

  const handleDownload = async (repo: string, fileOrPath: HfFile | string) => {
    const path = typeof fileOrPath === "string" ? fileOrPath : fileOrPath.path;
    const sha256 = typeof fileOrPath === "string" ? null : fileOrPath.sha256;
    setDownloadError(null);
    try {
      const job = await api.hfDownload(repo, path, sha256);
      setDownloadJobs((prev) => [...prev, { job, repo, file: path, downloaded: 0, total: null }]);
    } catch (e) {
      setDownloadError(`Could not start download of ${path}: ${errorText(e)}`);
    }
  };

  const filteredFiles = files.filter((f) => !f.mmproj && !f.extra_shard);

  // ─── GGUF filter for HuggingFace files ──────────────────────────

  const ggufFiles = hfFiles.filter((f) => f.path.endsWith(".gguf"));

  return (
    <div>
      <h1 className="big">Models</h1>
      <p className="lead">Browse your local model library, download from Hugging Face, and check fit estimates.</p>

      {/* Tab navigation */}
      <section className="toolbar" style={{ borderBottom: "none", marginBottom: 0 }}>
        <button
          className={activeTab === "library" ? "primary" : ""}
          onClick={() => setActiveTab("library")}
        >
          Library
        </button>
        <button
          className={activeTab === "downloads" ? "primary" : ""}
          onClick={() => setActiveTab("downloads")}
        >
          Downloads
        </button>
        <button
          className={activeTab === "storage" ? "primary" : ""}
          onClick={() => setActiveTab("storage")}
        >
          Storage
        </button>
      </section>

      {activeTab === "storage" && <SharedStorage />}

      {/* ═══════════ LIBRARY TAB ═══════════ */}
      {activeTab === "library" && (
        <>
          <section>
            <h2>Library</h2>
            {filteredFiles.length === 0 ? (
              <div className="empty-state">
                <p className="big">No models in your library</p>
                <p>Download a GGUF from Hugging Face on the Downloads tab to get started.</p>
              </div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>File</th>
                    <th>Repo</th>
                    <th className="num">Size</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredFiles.map((f) => (
                    <tr
                      key={f.path}
                      className={`selectable ${selectedPath === f.path ? "selected" : ""}`}
                      onClick={() => handleSelectFile(f.path)}
                    >
                      <td>{f.file_name}</td>
                      <td>{f.repo ?? "-"}</td>
                      <td className="num mono">{bytes(f.size)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {selectedPath && (
              <div style={{ marginTop: "16px" }}>
                {/* GGUF Info Card */}
                {ggufInfo ? (
                  <div className="card">
                    <h3>Model Details</h3>
                    <p><strong>Architecture:</strong> {ggufInfo.architecture ?? "-"}</p>
                    <p><strong>Name:</strong> {ggufInfo.name ?? "-"}</p>
                    <p><strong>Layers (block_count):</strong> {ggufInfo.block_count ?? "-"}</p>
                    <p><strong>Trained Context:</strong> {ggufInfo.context_length != null ? `${ggufInfo.context_length.toLocaleString("en-US")} tokens` : "-"}</p>
                    <p><strong>KV Heads:</strong> {ggufInfo.head_count_kv ?? "-"}</p>
                    <p><strong>Experts:</strong> {ggufInfo.expert_count ?? "-"}</p>
                    {hfInfo && (
                      <div className="muted" style={{ marginTop: "8px" }}>
                        <p>
                          <strong>Hugging Face:</strong>{" "}
                          <a href={`https://huggingface.co/${hfInfo.id}`} target="_blank" rel="noreferrer">{hfInfo.id}</a>
                        </p>
                        <p>
                          License {hfInfo.license ?? "not stated"} · {hfInfo.downloads.toLocaleString("en-US")} downloads · {hfInfo.likes} likes
                          {hfInfo.gated ? " · gated" : ""}
                        </p>
                        {hfInfo.base_model && <p>Base model: {hfInfo.base_model}</p>}
                      </div>
                    )}

                    {/* Fit Estimate Controls */}
                    <div className="form" style={{ marginTop: "12px" }}>
                      <label>
                        Context
                        <input
                          type="number"
                          value={context}
                          onChange={(e) => setContext(Number(e.target.value))}
                        />
                      </label>
                      <label>
                        KV cache
                        <select value={kvCache} onChange={(e) => setKvCache(e.target.value)}>
                          <option value="f16">f16</option>
                          <option value="q8_0">q8_0</option>
                          <option value="q4_0">q4_0</option>
                        </select>
                      </label>
                    </div>

                    {/* Fit Verdict */}
                    {fitEstimate && (
                      <div style={{ marginTop: "12px" }}>
                        {fitEstimate.verdict === "fits_vram" && <p className="pill ok">Fits in VRAM</p>}
                        {fitEstimate.verdict === "partial_offload" && (
                          <p><span className="pill warn">Needs partial offload ({pct(fitEstimate.gpu_fraction)} on GPU)</span></p>
                        )}
                        {fitEstimate.verdict === "does_not_fit" && <p className="pill bad">Does not fit</p>}
                        <p className="mono">Total: {bytes(fitEstimate.total_bytes)}</p>
                        <FitDetails estimate={fitEstimate} info={ggufInfo} />
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="muted">Loading model info...</p>
                )}

                {/* Expose Button */}
                <button onClick={handleExpose} style={{ marginTop: "12px" }}>Add to LM Studio</button>
                {exposeResult && (
                  <div style={{ marginTop: "8px" }}>
                    {exposeResult === "hardlink" && <p>Added as a hard link (no extra disk space).</p>}
                    {exposeResult === "symlink" && <p>Added as a symbolic link.</p>}
                    {exposeResult === "copy" && <p>Copied.</p>}
                    {exposeResult === "existing" && <p>Already there.</p>}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Suggested Models Section */}
          <section style={{ marginTop: 24 }}>
            <h2>Suggested models</h2>
            {suggestedError && (
              <div className="notice error">{suggestedError}</div>
            )}
            {!suggestedError && suggestedModels.length === 0 && (
              <div className="empty-state">
                <p className="big">No suggestions for this PC</p>
                <p>Suggestions appear once hardware info is available and the catalog has entries.</p>
              </div>
            )}
            {!suggestedError && suggestedModels.length > 0 && (
              <div className="cards">
                {suggestedModels.map((entry) => {
                  const fitLabel = entry.fit;
                  let pillClass = "";
                  let pillText = "";
                  switch (fitLabel) {
                    case "fits":
                      pillClass = "ok";
                      pillText = "Fits your GPU";
                      break;
                    case "tight":
                      pillClass = "warn";
                      pillText = "Tight fit";
                      break;
                    case "offload":
                      pillClass = "warn";
                      pillText = "Needs RAM offload";
                      break;
                    case "too_big":
                      pillClass = "bad";
                      pillText = "Too big for this PC";
                      break;
                  }

                  return (
                    <div className="card" key={entry.model.id}>
                      <h3>{entry.model.name}</h3>
                      <p><strong>Params:</strong> {entry.model.params}</p>
                      <p><strong>Quant:</strong> {entry.model.quant.toLowerCase()}</p>
                      <p><strong>Size:</strong> {bytes(entry.model.bytes)}</p>
                      <p className="muted">{entry.model.summary}</p>
                      {pillText && (
                        <span className={`pill ${pillClass}`}>{pillText}</span>
                      )}
                      {entry.downloaded ? (
                        <span className="pill">Downloaded</span>
                      ) : (
                        <button
                          aria-label={`Download ${entry.model.name}`}
                          onClick={() => handleDownload(entry.model.repo, entry.model.file)}
                        >
                          Download
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* ═══════════ DOWNLOADS TAB (Feature 1) ═══════════ */}
      {activeTab === "downloads" && (
        <section>
          <h2>Download from Hugging Face</h2>

          {downloadError && (
            <div className="notice error" role="alert">{downloadError}</div>
          )}

          {/* Search bar, Stability Matrix style */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleHfSearch(hfQuery);
            }}
            className="toolbar"
            style={{ borderBottom: "none", marginBottom: 0 }}
          >
            <input
              type="text"
              placeholder="Search Hugging Face (GGUF models)..."
              value={hfQuery}
              onChange={(e) => setHfQuery(e.target.value)}
              style={{ flex: 1 }}
            />
            <button type="submit">Search</button>
          </form>

          {/* Search results: model cards */}
          {hfModels.length > 0 && (
            <div className="cards" style={{ marginTop: 16 }}>
              {hfModels.map((m) => (
                <article key={m.id} className="card" style={{ cursor: "pointer" }} onClick={() => handleHfModelClick(m.id, m.id)}>
                  <h3>{m.id}</h3>
                  <p className="muted">
                    {m.downloads.toLocaleString()} downloads · {m.likes} likes
                  </p>
                </article>
              ))}
            </div>
          )}

          {/* Repo file tree, Stability Matrix style */}
          {selectedRepo && hfFiles.length > 0 && (
            <section style={{ marginTop: 24 }}>
              <h3>Files in {selectedRepo}</h3>

              {/* Filter controls */}
              <div className="form" style={{ marginBottom: 12 }}>
                <label>
                  Quant filter
                  <input
                    type="text"
                    placeholder="e.g. Q4, Q8, Q2..."
                    value={downloadFilterQuant}
                    onChange={(e) => setDownloadFilterQuant(e.target.value)}
                  />
                </label>
              </div>

              {/* GGUF files table */}
              <table>
                <thead>
                  <tr>
                    <th>File</th>
                    <th>Quant</th>
                    <th className="num">Size</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {ggufFiles.map((f, idx) => (
                    <tr key={idx}>
                      <td title={f.path}>{f.path}</td>
                      <td>{f.quant ?? "-"}</td>
                      <td className="num mono">{bytes(f.size)}</td>
                      <td>
                        {downloadJobs.some((j) => j.file === f.path) ? (
                          <span className="pill ok">Downloading</span>
                        ) : (
                          <button aria-label={`Download ${f.path}`} onClick={() => handleDownload(selectedRepo, f)}>
                            Download
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {ggufFiles.length === 0 && hfFiles.length > 0 && (
                <p className="muted">No GGUF files found. Try a different search.</p>
              )}
            </section>
          )}

          {/* Active download progress */}
          {downloadJobs.length > 0 && (
            <section style={{ marginTop: 24 }}>
              <h3>Active downloads</h3>
              {downloadJobs.map((job) => (
                <div key={job.job} className="card" style={{ marginBottom: 8 }}>
                  <p><strong>{job.file || "Download in progress"}</strong></p>
                  <div className="bar">
                    <span style={{ width: job.total ? `${Math.min(100, (job.downloaded / job.total) * 100)}%` : "0%" }} />
                  </div>
                  <p className="mono" style={{ fontSize: 12 }}>
                    {job.total ? `${bytes(job.downloaded)} / ${bytes(job.total)}` : `${bytes(job.downloaded)} downloaded…`}
                  </p>
                </div>
              ))}
            </section>
          )}

          {/* Nothing to show yet */}
          {hfModels.length === 0 && selectedRepo === null && downloadJobs.length === 0 && (
            <div className="empty-state" style={{ marginTop: 16 }}>
              <p className="big">Search for a model</p>
              <p>Popular repos include unsloth/Qwen3.6-GGUF, TheBloke variants, and more.</p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
