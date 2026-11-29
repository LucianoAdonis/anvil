import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { FitEstimate, GgufInfo, JobDoneEvent, JobProgressEvent, LibraryFile, SuggestedEntry } from "../lib/api";
import { bytes, errorText, pct } from "../lib/format";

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
  const [hfModels, setHfModels] = useState<{ id: string; downloads: number }[]>([]);
  const [hfFiles, setHfFiles] = useState<import("../lib/api").HfFile[]>([]);

  // Download progress state
  const [downloadProgress, setDownloadProgress] = useState<{ job: number; downloaded: number; total: number } | null>(null);

  // Suggested models state
  const [suggestedModels, setSuggestedModels] = useState<SuggestedEntry[]>([]);
  const [suggestedError, setSuggestedError] = useState<string | null>(null);

  useEffect(() => {
    api.libraryScan().then(setFiles).catch((e) => console.error(e));
  }, []);

  // Subscribe to job progress/done once
  useEffect(() => {
    let unsubProgress: (() => void) | null = null;
    let unsubDone: (() => void) | null = null;

    api.onJobProgress((e: JobProgressEvent<{ downloaded?: number; total?: number }>) => {
      if (e.kind === "download" && e.data.downloaded !== undefined) {
        setDownloadProgress({ job: e.job, downloaded: e.data.downloaded!, total: e.data.total! });
      }
    }).then((fn) => { unsubProgress = fn; });

    api.onJobDone((e: JobDoneEvent) => {
      if (e.kind === "download" && e.ok) {
        setDownloadProgress(null);
        // Rescan library after finished download
        api.libraryScan().then(setFiles).catch(() => {});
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

  const handleSelectFile = async (path: string) => {
    setSelectedPath(path);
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

  const handleHfSearch = async (query: string) => {
    if (!query.trim()) return;
    try {
      const models = await api.hfSearch(query);
      setHfModels(models);
    } catch (e) {
      console.error(e);
    }
  };

  const handleHfModelClick = async (id: string) => {
    try {
      const files = await api.hfFiles(id);
      setHfFiles(files);
    } catch (e) {
      console.error(e);
    }
  };

  const handleDownload = async (repo: string, fileOrPath: string | import("../lib/api").HfFile) => {
    const path = typeof fileOrPath === "string" ? fileOrPath : fileOrPath.path;
    const sha256 = typeof fileOrPath === "string" ? null : fileOrPath.sha256;
    try {
      await api.hfDownload(repo, path, sha256);
    } catch (e) {
      console.error(e);
    }
  };

  const filteredFiles = files.filter((f) => !f.mmproj && !f.extra_shard);

  return (
    <div>
      <h1>Models</h1>

      {/* Library Section */}
      <section>
        <h2>Library</h2>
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
                    {fitEstimate.verdict === "fits_vram" && <p>Fits in VRAM</p>}
                    {fitEstimate.verdict === "partial_offload" && (
                      <p>Needs partial offload ({pct(fitEstimate.gpu_fraction)} on GPU)</p>
                    )}
                    {fitEstimate.verdict === "does_not_fit" && <p>Does not fit</p>}
                    <p className="mono">Total: {bytes(fitEstimate.total_bytes)}</p>
                  </div>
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
            ) : (
              <p className="muted">Loading model info...</p>
            )}
          </div>
        )}
      </section>

      {/* Download from Hugging Face Section */}
      <section>
        <h2>Download from Hugging Face</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleHfSearch(hfQuery);
          }}
        >
          <label>
            Search Hugging Face (GGUF)
            <input
              type="text"
              placeholder="Search Hugging Face (GGUF)"
              value={hfQuery}
              onChange={(e) => setHfQuery(e.target.value)}
            />
          </label>
        </form>

        {hfModels.length > 0 && (
          <div style={{ marginTop: "12px" }}>
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th className="num">Downloads</th>
                </tr>
              </thead>
              <tbody>
                {hfModels.map((m) => (
                  <tr
                    key={m.id}
                    className="selectable"
                    onClick={() => handleHfModelClick(m.id)}
                  >
                    <td>{m.id}</td>
                    <td className="num mono">{m.downloads.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {hfFiles.length > 0 && (
              <div style={{ marginTop: "12px" }}>
                <h3>Available Files</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Path</th>
                      <th>Quant</th>
                      <th className="num">Size</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hfFiles.map((f, idx) => (
                      <tr key={idx}>
                        <td>{f.path}</td>
                        <td>{f.quant ?? "-"}</td>
                        <td className="num mono">{bytes(f.size)}</td>
                        <td>
                          <button onClick={() => handleDownload(hfModels[0]?.id || "", f)}>
                            Download
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Download Progress */}
        {downloadProgress && (
          <div style={{ marginTop: "12px" }}>
            <p className="muted">Downloading...</p>
            <div className="bar">
              <span style={{ width: `${(downloadProgress.downloaded / downloadProgress.total) * 100}%` }} />
            </div>
            <p className="mono">{bytes(downloadProgress.downloaded)} / {bytes(downloadProgress.total)}</p>
          </div>
        )}
      </section>

      {/* Suggested Models Section */}
      <section>
        <h2>Suggested models</h2>
        {suggestedError && (
          <div className="notice error">{suggestedError}</div>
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
    </div>
  );
}
