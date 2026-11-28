import { useState, useEffect } from "react";
import { api, ENGINE_NAMES } from "../lib/api";
import type { EngineStatus, Suite, Profile, BenchResult, BenchProgress, JobDoneEvent } from "../lib/api";
import { tps, errorText } from "../lib/format";

export default function Benchmarks() {
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [suites, setSuites] = useState<Suite[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [results, setResults] = useState<BenchResult[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Form state
  const [selectedEngineUrl, setSelectedEngineUrl] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [selectedSuiteId, setSelectedSuiteId] = useState("quick");
  const [thinking, setThinking] = useState<"off" | "on" | "default">("off");
  const [selectedProfileName, setSelectedProfileName] = useState("");

  // Run state
  const [running, setRunning] = useState(false);
  const [jobId, setJobId] = useState<number | null>(null);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);

  // View state
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const [markdownContent, setMarkdownContent] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());

  // Share state
  const [shareInfo, setShareInfo] = useState<{ available: boolean; enabled: boolean }>({ available: false, enabled: false });
  const [shareStatuses, setShareStatuses] = useState<Map<string, "Shared" | "Already shared" | string>>(new Map());

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        setError(null);
        const [engs, svs, prfs, res] = await Promise.all([
          api.enginesDetect(),
          api.suites(),
          api.profilesList(),
          api.resultsList(),
        ]);
        if (cancelled) return;
        setEngines(engs);
        setSuites(svs);
        setProfiles(prfs);
        setResults(res);

        // Default selections
        if (engs.length > 0 && !selectedEngineUrl) {
          setSelectedEngineUrl(engs[0].base_url);
        }
      } catch (e: unknown) {
        if (!cancelled) setError(errorText(e));
      }
    }
    load();
    return () => { cancelled = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let cancelled = false;
    async function loadSettings() {
      try {
        const [settings, share] = await Promise.all([
          api.settingsGet(),
          api.shareInfo(),
        ]);
        if (cancelled) return;
        setSelectedSuiteId(settings.default_suite || "quick");
        setThinking((settings.default_thinking as "off" | "on" | "default") || "off");
        setShareInfo({ available: share.available, enabled: share.enabled });
      } catch {
        // ignore failures
      }
    }
    loadSettings();
    return () => { cancelled = true; };
  }, []);

  const currentEngine = engines.find((e) => e.base_url === selectedEngineUrl);
  const nonEmbeddingModels = currentEngine?.models.filter((m) => !m.embedding) ?? [];

  useEffect(() => {
    if (nonEmbeddingModels.length > 0 && !selectedModel) {
      setSelectedModel(nonEmbeddingModels[0].id);
    } else if (nonEmbeddingModels.length === 0) {
      setSelectedModel("");
    }
  }, [nonEmbeddingModels, selectedModel]);

  const currentSuite = suites.find((s) => s.id === selectedSuiteId);

  // Subscribe/unsubscribe job listeners once on first run
  useEffect(() => {
    if (!running || jobId === null) return;

    let unsubProgress: (() => void) | undefined;
    let unsubDone: (() => void) | undefined;

    async function subscribe() {
      try {
        unsubProgress = await api.onJobProgress((e) => {
          const data = e.data as BenchProgress;
          if (data.type === "warmup") {
            setLogLines((prev) => [...prev, "warm-up"]);
          } else if (data.type === "scenario") {
            setLogLines((prev) => [...prev, `[${data.index + 1}/${data.total}] ${data.id}`]);
          } else if (data.type === "request") {
            if (data.error) {
              setLogLines((prev) => [...prev, `${data.done}/${data.total}: error: ${data.error}`]);
            } else if (data.metrics) {
              const ttft = data.metrics.ttft_s;
              const decodeTps = data.metrics.decode_tps;
              setLogLines((prev) => [
                ...prev,
                `${data.done}/${data.total}: ttft ${ttft.toFixed(2)} s, decode ${tps(decodeTps)} tok/s`,
              ]);
            }
          }
        });
        unsubDone = await api.onJobDone((e: JobDoneEvent) => {
          if (e.job === jobId && e.kind === "bench") {
            setRunning(false);
            setLogLines((prev) => [...prev, e.message]);
            setDoneMessage(e.message);
            // Reload results
            api.resultsList().then(setResults).catch(() => {});
          }
        });
      } catch (e: unknown) {
        console.error("Failed to subscribe", e);
      }
    }

    subscribe();

    return () => {
      unsubProgress?.();
      unsubDone?.();
    };
  }, [running, jobId]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleRun = async () => {
    if (!currentEngine) return;
    setError(null);
    setDoneMessage(null);
    setLogLines([]);
    setRunning(true);

    try {
      const profileObj = profiles.find((p) => p.name === selectedProfileName) ?? null;
      // If a profile is chosen, thinking is sent as null. Otherwise send the selected thinking value.
      const thinkingToSend = selectedProfileName ? null : (thinking as "off" | "on" | "default");

      const id = await api.benchRun({
        base_url: currentEngine.base_url,
        model: selectedModel,
        suite: selectedSuiteId,
        engine: currentEngine.kind,
        engine_version: currentEngine.version,
        profile: profileObj,
        thinking: thinkingToSend,
      });
      setJobId(id);
    } catch (e: unknown) {
      setError(errorText(e));
      setRunning(false);
    }
  };

  const handleCancel = async () => {
    if (jobId !== null) {
      try {
        await api.jobCancel(jobId);
      } catch {
        // ignore
      } finally {
        setRunning(false);
      }
    }
  };

  const handleResultClick = async (id: string) => {
    setSelectedResultId(id);
    try {
      const md = await api.resultMarkdown(id, null);
      setMarkdownContent(md);
    } catch {
      // ignore
    }
  };

  const handleCompare = async () => {
    if (checkedIds.size !== 2) return;
    // Find first two checked IDs in table order (results array order)
    const sortedChecked = results.filter((r) => checkedIds.has(r.id));
    if (sortedChecked.length < 2) return;
    try {
      const md = await api.resultMarkdown(sortedChecked[0].id, sortedChecked[1].id);
      setMarkdownContent(md);
      setSelectedResultId(null); // Clear single result view to show compare
    } catch {
      // ignore
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm("Delete this result?")) return;
    try {
      await api.resultDelete(id);
      setResults((prev) => prev.filter((r) => r.id !== id));
      // If the deleted result was selected or checked, update state
      if (selectedResultId === id) {
        setSelectedResultId(null);
        setMarkdownContent(null);
      }
      setCheckedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    } catch {
      // ignore
    }
  };

  const handleShare = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const outcome = await api.resultShare(id);
      setShareStatuses((prev) => {
        const next = new Map(prev);
        next.set(id, outcome.status === "duplicate" ? "Already shared" : "Shared");
        return next;
      });
    } catch (err: unknown) {
      setShareStatuses((prev) => {
        const next = new Map(prev);
        next.set(id, errorText(err));
        return next;
      });
    }
  };

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Derived state for markdown display
  const isComparing = selectedResultId === null && checkedIds.size === 2;
  const compareFirst = results.find((r) => checkedIds.has(r.id));

  // Compute max decode tps for bar chart scaling
  let maxDecodeTps = 0;
  for (const r of results) {
    const chatScenario = r.scenarios.find((s) => s.id === "chat");
    if (chatScenario?.decode_tps.median != null && chatScenario.decode_tps.median > maxDecodeTps) {
      maxDecodeTps = chatScenario.decode_tps.median;
    }
  }

  return (
    <div>
      <h1>Benchmarks</h1>

      {error && <div className="notice error">{error}</div>}

      {/* Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleRun();
        }}
        className="form"
      >
        <label>
          Engine
          <select
            value={selectedEngineUrl}
            onChange={(e) => setSelectedEngineUrl(e.target.value)}
            disabled={running}
          >
            {engines.map((eng) => (
              <option key={eng.base_url} value={eng.base_url}>
                {`${ENGINE_NAMES[eng.kind]} ${eng.base_url}`}
              </option>
            ))}
          </select>
        </label>

        <label>
          Model
          <select
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            disabled={running || nonEmbeddingModels.length === 0}
          >
            {nonEmbeddingModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </select>
        </label>

        <label>
          Suite
          <select
            value={selectedSuiteId}
            onChange={(e) => setSelectedSuiteId(e.target.value)}
            disabled={running}
          >
            {suites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id}
              </option>
            ))}
          </select>
        </label>

        <label>
          Thinking
          <select
            value={thinking}
            onChange={(e) => setThinking(e.target.value as "off" | "on" | "default")}
            disabled={running || !!selectedProfileName}
          >
            <option value="off">off</option>
            <option value="on">on</option>
            <option value="default">default</option>
          </select>
        </label>

        <label>
          Profile
          <select
            value={selectedProfileName}
            onChange={(e) => setSelectedProfileName(e.target.value)}
            disabled={running}
          >
            <option value="">none</option>
            {profiles.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </label>

        <button type="submit" className="primary" disabled={running || !selectedEngineUrl || !selectedModel}>
          Run
        </button>
      </form>

      {/* Suite Description */}
      {currentSuite && (
        <div className="muted">
          {currentSuite.description}
        </div>
      )}

      {/* Running UI */}
      {(running || doneMessage) && (
        <div style={{ marginTop: "16px" }}>
          <div className="row">
            {running && (
              <>
                <button onClick={handleCancel} className="danger">
                  Cancel
                </button>
              </>
            )}
            {doneMessage && <span>{doneMessage}</span>}
          </div>
          {logLines.length > 0 && (
            <pre className="log" style={{ marginTop: "8px" }}>
              {logLines.join("\n")}
            </pre>
          )}
        </div>
      )}

      {/* Markdown View */}
      {(markdownContent || isComparing) && (
        <div style={{ marginTop: "16px" }}>
          <pre className="markdown">
            {isComparing ? `${compareFirst?.id}\n\n${markdownContent}` : markdownContent}
          </pre>
        </div>
      )}

      {/* Results Table */}
      <h2>Results</h2>
      
      {/* Decode Bar Chart */}
      {results.length > 0 && maxDecodeTps > 0 && (
        <div style={{ marginBottom: "16px" }}>
          <table>
            <thead>
              <tr>
                <th>Model</th>
                <th>Chat decode bar</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => {
                const chatScenario = r.scenarios.find((s) => s.id === "chat");
                const median = chatScenario?.decode_tps.median ?? 0;
                const pct = (median / maxDecodeTps) * 100;
                return (
                  <tr key={`chart-${r.id}`}>
                    <td className="mono">{r.model}</td>
                    <td style={{ width: "60%" }}>
                      <div className="bar">
                        <span data-testid="decode-bar" style={{ width: `${pct}%` }} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <table>
        <thead>
          <tr>
            <th style={{ width: "40px" }}></th>
            <th>Result</th>
            <th>Engine</th>
            <th>Model</th>
            <th>Suite</th>
            <th>Thinking</th>
            <th className="num">Chat decode (tok/s)</th>
            <th>Verdict</th>
            <th style={{ width: "80px" }}></th>
          </tr>
        </thead>
        <tbody>
          {results.map((r) => {
            const chatScenario = r.scenarios.find((s) => s.id === "chat");
            const decodeTpsMedian = chatScenario?.decode_tps.median ?? null;
            const shareStatus = shareStatuses.get(r.id);
            const showShare = shareInfo.available && shareInfo.enabled && r.validity !== "invalid" && !shareStatus;
            
            return (
              <tr
                key={r.id}
                className={`selectable ${checkedIds.has(r.id) ? "selected" : ""}`}
                onClick={() => handleResultClick(r.id)}
              >
                <td>
                  <input
                    type="checkbox"
                    checked={checkedIds.has(r.id)}
                    onChange={(e) => {
                      e.stopPropagation();
                      toggleCheck(r.id);
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                </td>
                <td className="mono">{r.id}</td>
                <td>{ENGINE_NAMES[r.engine] ?? r.engine}{r.engine_version ? ` ${r.engine_version}` : ""}</td>
                <td>{r.model}</td>
                <td>{r.suite}</td>
                <td>{r.thinking || "default"}</td>
                <td className="num mono">{tps(decodeTpsMedian)}</td>
                <td>
                  <span className={`pill ${r.validity === "valid" ? "ok" : r.validity === "noisy" ? "warn" : "bad"}`}>
                    {r.validity}
                  </span>
                </td>
                <td>
                  {showShare && (
                    <button
                      className="primary"
                      onClick={(e) => handleShare(r.id, e)}
                    >
                      Share
                    </button>
                  )}
                  {shareStatus && (
                    <span style={{ fontSize: "12px", color: shareStatus === "Shared" ? "var(--ok)" : shareStatus === "Already shared" ? "var(--text-2)" : "var(--bad)" }}>
                      {shareStatus}
                    </span>
                  )}
                  <button
                    className="danger"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(r.id);
                    }}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Compare Button */}
      <div className="toolbar">
        <button
          onClick={handleCompare}
          disabled={checkedIds.size !== 2}
        >
          Compare
        </button>
      </div>
    </div>
  );
}
