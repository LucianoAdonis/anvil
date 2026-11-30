import { useState, useEffect } from "react";
import { api, benchApi, ENGINE_NAMES } from "../lib/api";
import type { EngineStatus, Suite, Profile, BenchResult, BenchProgress, BenchProgressExtra, JobDoneEvent, RunTypeInfo } from "../lib/api";
import { tps, errorText } from "../lib/format";
import CapabilityTable from "../components/bench/CapabilityTable";
import CompareView from "../components/bench/CompareView";
import LiveProgress, { EMPTY_LIVE, type LiveState } from "../components/bench/LiveProgress";
import ResultDetail from "../components/bench/ResultDetail";
import { DEFAULT_RUN_OPTIONS, hostedTarget, parseLevels, RunTypeOptions, RunTypeSelect, type RunOptionsValue } from "../components/bench/RunOptions";
import { ThinkingCell } from "../components/bench/Thinking";
import { pct, progressFraction, progressLine } from "../components/bench/logic";

const FALLBACK_RUN_TYPES: RunTypeInfo[] = [{ id: "suite", name: "Speed suite", description: "The chosen suite once." }];

export default function Benchmarks() {
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [suites, setSuites] = useState<Suite[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [results, setResults] = useState<BenchResult[]>([]);
  const [runTypes, setRunTypes] = useState<RunTypeInfo[]>(FALLBACK_RUN_TYPES);
  const [error, setError] = useState<string | null>(null);

  // Form state
  const [selectedEngineUrl, setSelectedEngineUrl] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [selectedSuiteId, setSelectedSuiteId] = useState("quick");
  const [thinking, setThinking] = useState<"off" | "on" | "default">("off");
  const [selectedProfileName, setSelectedProfileName] = useState("");
  const [runOpts, setRunOpts] = useState<RunOptionsValue>(DEFAULT_RUN_OPTIONS);

  // Run state
  const [running, setRunning] = useState(false);
  const [jobId, setJobId] = useState<number | null>(null);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [capRefresh, setCapRefresh] = useState(0);

  // View state
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const [markdownContent, setMarkdownContent] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [comparing, setComparing] = useState<[string, string] | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);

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
    benchApi.runTypes().then((t) => !cancelled && t.length && setRunTypes(t)).catch(() => {});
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
  const currentRunType = runTypes.find((t) => t.id === runOpts.runType);
  const usesSuite = runOpts.runType === "suite" || runOpts.runType === "thinking-pair";

  const openResult = async (id: string) => {
    setSelectedResultId(id);
    setComparing(null);
    try {
      const md = await api.resultMarkdown(id, null);
      setMarkdownContent(md);
    } catch {
      setMarkdownContent(null);
    }
  };

  // Subscribe/unsubscribe job listeners once on first run
  useEffect(() => {
    if (!running || jobId === null) return;

    let unsubProgress: (() => void) | undefined;
    let unsubDone: (() => void) | undefined;

    async function subscribe() {
      try {
        unsubProgress = await api.onJobProgress((e) => {
          if (e.job !== jobId) return;
          const data = e.data as BenchProgress | BenchProgressExtra;
          if (data.type === "gpu") {
            setLive((prev) => ({ ...prev, gpu: [...prev.gpu.slice(-119), data.sample] }));
            return;
          }
          if (data.type === "phase") {
            setLive((prev) => ({ ...prev, phase: data.label, fraction: 0 }));
          }
          const fraction = progressFraction(data);
          if (fraction != null) setLive((prev) => ({ ...prev, fraction }));
          const line = progressLine(data);
          if (line) setLogLines((prev) => [...prev, line]);
        });
        unsubDone = await api.onJobDone((e: JobDoneEvent) => {
          if (e.job === jobId && e.kind === "bench") {
            setRunning(false);
            setLogLines((prev) => [...prev, e.message]);
            setDoneMessage(e.message);
            setCapRefresh((n) => n + 1);
            // Reload results and open the first new one.
            api.resultsList().then((res) => {
              setResults(res);
              const first = e.value?.split(",")[0];
              if (e.ok && first && res.some((r) => r.id === first)) openResult(first);
            }).catch(() => {});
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

  const startJob = (id: number) => {
    setError(null);
    setDoneMessage(null);
    setLogLines([]);
    setLive(EMPTY_LIVE);
    setRunning(true);
    setJobId(id);
  };

  const hosted = hostedTarget(runOpts);

  const handleRun = async () => {
    if (!currentEngine && !hosted) return;
    setError(null);
    setDoneMessage(null);
    setLogLines([]);
    setLive(EMPTY_LIVE);
    setRunning(true);

    try {
      const profileObj = profiles.find((p) => p.name === selectedProfileName) ?? null;
      // If a profile is chosen, thinking is sent as null. Otherwise send the selected thinking value.
      const thinkingToSend = selectedProfileName ? null : (thinking as "off" | "on" | "default");

      let id: number;
      if (runOpts.runType === "suite" && currentEngine) {
        id = await api.benchRun({
          base_url: currentEngine.base_url,
          model: selectedModel,
          suite: selectedSuiteId,
          engine: currentEngine.kind,
          engine_version: currentEngine.version,
          profile: profileObj,
          thinking: thinkingToSend,
        });
      } else {
        const levels = parseLevels(runOpts.levels);
        id = await benchApi.runTyped({
          run_type: runOpts.runType,
          base_url: hosted?.base_url ?? currentEngine!.base_url,
          model: hosted?.model ?? selectedModel,
          api_key: runOpts.apiKey || null,
          engine: hosted ? "openai" : currentEngine!.kind,
          engine_version: hosted ? null : currentEngine!.version,
          profile: profileObj,
          thinking: thinkingToSend,
          suite: usesSuite ? selectedSuiteId : null,
          levels: levels.length ? levels : null,
          agent_turns: runOpts.runType === "multi-agent" ? runOpts.agentTurns : null,
          label: runOpts.label || null,
          gpu_sampling: true,
        });
      }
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

  const handleCompare = async () => {
    if (checkedIds.size !== 2) return;
    // Find first two checked IDs in table order (results array order)
    const sortedChecked = results.filter((r) => checkedIds.has(r.id));
    if (sortedChecked.length < 2) return;
    setSelectedResultId(null);
    setComparing([sortedChecked[0].id, sortedChecked[1].id]);
    try {
      const md = await api.resultMarkdown(sortedChecked[0].id, sortedChecked[1].id);
      setMarkdownContent(md);
    } catch {
      setMarkdownContent(null);
    }
  };

  const handleImport = async (file: File | undefined) => {
    if (!file) return;
    setImportMessage(null);
    try {
      const r = await benchApi.resultImportLlmbench(await file.text());
      setResults((prev) => [r, ...prev.filter((x) => x.id !== r.id)]);
      setImportMessage(`Imported ${r.id}`);
    } catch (e: unknown) {
      setImportMessage(`Import failed: ${errorText(e)}`);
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

  const selectedResult = results.find((r) => r.id === selectedResultId) ?? null;
  const compareA = comparing ? results.find((r) => r.id === comparing[0]) : undefined;
  const compareB = comparing ? results.find((r) => r.id === comparing[1]) : undefined;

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
        <RunTypeSelect types={runTypes} value={runOpts} onChange={setRunOpts} disabled={running} />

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

        {usesSuite && (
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
        )}

        {runOpts.runType !== "thinking-pair" && (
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
        )}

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

        <RunTypeOptions value={runOpts} onChange={setRunOpts} disabled={running} />

        <button type="submit" className="primary" disabled={running || (!hosted && (!selectedEngineUrl || !selectedModel))}>
          Run
        </button>
      </form>

      {/* Run type and suite description */}
      {runOpts.runType !== "suite" && currentRunType && <div className="muted">{currentRunType.description}</div>}
      {usesSuite && currentSuite && (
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
          <LiveProgress live={live} lines={logLines} />
        </div>
      )}

      {/* Detail and comparison views */}
      {selectedResult && <ResultDetail result={selectedResult} results={results} markdown={markdownContent} />}
      {compareA && compareB && <CompareView a={compareA} b={compareB} />}
      {comparing && markdownContent && (
        <details>
          <summary>Markdown comparison</summary>
          <pre className="markdown">{markdownContent}</pre>
        </details>
      )}

      <CapabilityTable
        probe={currentEngine && selectedModel ? { base_url: currentEngine.base_url, model: selectedModel, api_key: null, engine: currentEngine.kind, engine_version: currentEngine.version } : null}
        running={running}
        onStart={startJob}
        refreshKey={capRefresh}
      />

      {/* Results Table */}
      <h2>Results</h2>

      <div className="toolbar">
        <label>
          Import llmbench result
          <input type="file" accept=".json,application/json" onChange={(e) => handleImport(e.target.files?.[0])} />
        </label>
        {importMessage && <span className="muted">{importMessage}</span>}
      </div>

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
              {results.filter((r) => r.scenarios.some((s) => s.id === "chat")).map((r) => {
                const chatScenario = r.scenarios.find((s) => s.id === "chat");
                const median = chatScenario?.decode_tps.median ?? 0;
                const pctWidth = (median / maxDecodeTps) * 100;
                return (
                  <tr key={`chart-${r.id}`}>
                    <td className="mono">{r.model}</td>
                    <td style={{ width: "60%" }}>
                      <div className="bar">
                        <span data-testid="decode-bar" style={{ width: `${pctWidth}%` }} />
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
            <th>Type</th>
            <th>Engine</th>
            <th>Model</th>
            <th>Suite</th>
            <th>Thinking</th>
            <th className="num">Chat decode (tok/s)</th>
            <th className="num">Accuracy</th>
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
                onClick={() => openResult(r.id)}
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
                <td className="muted">{r.run_type ?? "suite"}{r.source === "llmbench" ? " (llmbench)" : ""}</td>
                <td>{ENGINE_NAMES[r.engine] ?? r.engine}{r.engine_version ? ` ${r.engine_version}` : ""}</td>
                <td>{r.model}</td>
                <td>{r.suite}</td>
                <td><ThinkingCell r={r} /></td>
                <td className="num mono">{tps(decodeTpsMedian)}</td>
                <td className="num mono">{r.quality ? pct(r.quality.accuracy) : ""}</td>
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
