import { useState, useEffect, useRef } from "react";
import { api, ENGINE_NAMES } from "../lib/api";
import type { EngineStatus, Suite, Profile, BenchResult, BenchProgress, JobDoneEvent } from "../lib/api";
import { tps, errorText } from "../lib/format";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { Badge, Button, Card, CardHeader, Chip, Drawer, EmptyState, Icon, Notice, PageHeader, ProgressBar, Section, TableWrap, type Tone } from "../components/ui";

const VERDICT_TONE: Record<string, Tone> = { valid: "ok", noisy: "warn", invalid: "bad" };

function chatDecode(r: BenchResult): number | null {
  return r.scenarios.find((s) => s.id === "chat")?.decode_tps.median ?? null;
}

export default function Benchmarks() {
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [suites, setSuites] = useState<Suite[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [results, setResults] = useState<BenchResult[]>([]);
  const [loaded, setLoaded] = useState(false);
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
  const [progress, setProgress] = useState<number | null>(null);
  const scenarioPos = useRef({ index: 0, total: 1 });

  // View state
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const [markdownContent, setMarkdownContent] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [reportOpen, setReportOpen] = useState(false);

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
      } finally {
        if (!cancelled) setLoaded(true);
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

  // Subscribe to job events while a run is active.
  useEffect(() => {
    if (!running || jobId === null) return;

    let unsubProgress: (() => void) | undefined;
    let unsubDone: (() => void) | undefined;
    let disposed = false;

    async function subscribe() {
      try {
        const p = await api.onJobProgress((e) => {
          const data = e.data as BenchProgress;
          if (data.type === "warmup") {
            setLogLines((prev) => [...prev, "warm-up"]);
          } else if (data.type === "scenario") {
            scenarioPos.current = { index: data.index, total: Math.max(1, data.total) };
            setProgress(data.index / Math.max(1, data.total));
            setLogLines((prev) => [...prev, `[${data.index + 1}/${data.total}] ${data.id}`]);
          } else if (data.type === "request") {
            const pos = scenarioPos.current;
            if (data.total > 0) setProgress((pos.index + data.done / data.total) / pos.total);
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
          } else if (data.type === "finished") {
            setProgress(1);
          }
        });
        if (disposed) p(); else unsubProgress = p;
        const d = await api.onJobDone((e: JobDoneEvent) => {
          if (e.job === jobId && e.kind === "bench") {
            setRunning(false);
            setProgress(1);
            setLogLines((prev) => [...prev, e.message]);
            setDoneMessage(e.message);
            api.resultsList().then(setResults).catch(() => {});
          }
        });
        if (disposed) d(); else unsubDone = d;
      } catch (e: unknown) {
        console.error("Failed to subscribe", e);
      }
    }

    subscribe();

    return () => {
      disposed = true;
      unsubProgress?.();
      unsubDone?.();
    };
  }, [running, jobId]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleRun = async () => {
    if (!currentEngine) return;
    setError(null);
    setDoneMessage(null);
    setLogLines([]);
    setProgress(null);
    setRunning(true);

    try {
      const profileObj = profiles.find((p) => p.name === selectedProfileName) ?? null;
      // With a profile, thinking comes from the profile (sent as null). Otherwise send the selected value.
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
    setReportOpen(true);
    try {
      const md = await api.resultMarkdown(id, null);
      setMarkdownContent(md);
    } catch {
      // ignore
    }
  };

  const handleCompare = async () => {
    if (checkedIds.size !== 2) return;
    // The first two checked ids in table order.
    const sortedChecked = results.filter((r) => checkedIds.has(r.id));
    if (sortedChecked.length < 2) return;
    try {
      const md = await api.resultMarkdown(sortedChecked[0].id, sortedChecked[1].id);
      setMarkdownContent(md);
      setSelectedResultId(null); // Clear single result view to show compare
      setReportOpen(true);
    } catch {
      // ignore
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm("Delete this result?")) return;
    try {
      await api.resultDelete(id);
      setResults((prev) => prev.filter((r) => r.id !== id));
      if (selectedResultId === id) {
        setSelectedResultId(null);
        setMarkdownContent(null);
        setReportOpen(false);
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

  // Report drawer content
  const isComparing = selectedResultId === null && checkedIds.size === 2;
  const compareFirst = results.find((r) => checkedIds.has(r.id));
  const reportText = isComparing ? `${compareFirst?.id}\n\n${markdownContent}` : markdownContent;
  const showReport = reportOpen && (markdownContent || isComparing);

  // Scale for the decode chart
  let maxDecodeTps = 0;
  for (const r of results) {
    const median = chatDecode(r);
    if (median != null && median > maxDecodeTps) maxDecodeTps = median;
  }

  const selectedEngineMeta = currentEngine ? engineMeta(currentEngine.kind) : null;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Measure"
        title="Benchmarks"
        description="Standard suites with deterministic prompts. Every result records its thinking state, and results with different thinking states are never ranked as a race."
      />

      {error && <Notice tone="error">{error}</Notice>}

      <div className="split">
        <Card>
          <CardHeader
            title="New run"
            icon={selectedEngineMeta ? <EngineIcon monogram={selectedEngineMeta.monogram} color={selectedEngineMeta.color} size={26} /> : undefined}
          />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleRun();
            }}
            className="stack"
          >
            <div className="form-2">
              <label>
                Engine
                <select value={selectedEngineUrl} onChange={(e) => setSelectedEngineUrl(e.target.value)} disabled={running}>
                  {engines.map((eng) => (
                    <option key={eng.base_url} value={eng.base_url}>
                      {`${ENGINE_NAMES[eng.kind]} ${eng.base_url}`}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Model
                <select value={selectedModel} onChange={(e) => setSelectedModel(e.target.value)} disabled={running || nonEmbeddingModels.length === 0}>
                  {nonEmbeddingModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="form-3">
              <label>
                Suite
                <select value={selectedSuiteId} onChange={(e) => setSelectedSuiteId(e.target.value)} disabled={running}>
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
                <select value={selectedProfileName} onChange={(e) => setSelectedProfileName(e.target.value)} disabled={running}>
                  <option value="">none</option>
                  {profiles.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {selectedProfileName && <p className="small muted">Thinking comes from the profile.</p>}
            {loaded && engines.length === 0 && (
              <Notice tone="warn">No engine detected. Start one on the Engines page, then come back.</Notice>
            )}
            <div className="row">
              <Button type="submit" variant="primary" icon="play" disabled={running || !selectedEngineUrl || !selectedModel}>
                Run benchmark
              </Button>
              {running && (
                <Button variant="danger" icon="stop" onClick={handleCancel}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        </Card>

        <Card>
          {running || doneMessage ? (
            <>
              <CardHeader
                title="Progress"
                actions={running ? <Badge tone="accent" dot>Running</Badge> : <Badge tone="ok" dot>Finished</Badge>}
              />
              <div className="stack">
                <ProgressBar label="Benchmark progress" value={running ? progress : 1} size="lg" tone={running ? undefined : "ok"} />
                {doneMessage && <p className="small">{doneMessage}</p>}
                {logLines.length > 0 && <pre className="console" style={{ maxHeight: 220 }}>{logLines.join("\n")}</pre>}
              </div>
            </>
          ) : (
            <>
              <CardHeader title={currentSuite ? `${currentSuite.name} suite` : "Suite"} />
              {currentSuite ? (
                <div className="stack">
                  <p className="muted">{currentSuite.description}</p>
                  {currentSuite.scenarios.length > 0 && (
                    <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0, gap: 8 }}>
                      {currentSuite.scenarios.map((s) => (
                        <li key={s.id} className="row" style={{ justifyContent: "space-between", flexWrap: "nowrap" }}>
                          <span className="truncate">
                            <Chip>{s.id}</Chip> <span className="small muted">{s.description}</span>
                          </span>
                          <span className="small subtle num" style={{ whiteSpace: "nowrap" }}>{s.concurrency}x, {s.repeats} reps</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <p className="muted">Pick a suite to see its scenarios.</p>
              )}
            </>
          )}
        </Card>
      </div>

      <Section
        title="Results"
        hint={results.length ? `${results.length} saved` : undefined}
        actions={
          <>
            <span className="small subtle">{checkedIds.size === 2 ? "Two selected" : "Select two to compare"}</span>
            <Button icon="compare" onClick={handleCompare} disabled={checkedIds.size !== 2}>
              Compare
            </Button>
          </>
        }
      >
        {results.length === 0 ? (
          <EmptyState icon="benchmarks" title="No results yet">
            Run a suite above. Each run is saved with its machine summary, thinking state and a validity verdict.
          </EmptyState>
        ) : (
          <div className="stack-lg">
            {maxDecodeTps > 0 && (
              <Card>
                <CardHeader title="Chat decode speed" actions={<span className="small subtle">Median tokens per second, higher is faster</span>} />
                <div className="stack" style={{ gap: 10 }}>
                  {results.map((r) => {
                    const median = chatDecode(r) ?? 0;
                    const pctWidth = (median / maxDecodeTps) * 100;
                    return (
                      <div key={`chart-${r.id}`} style={{ display: "grid", gridTemplateColumns: "minmax(140px, 220px) minmax(0, 1fr) 96px", gap: 12, alignItems: "center" }}>
                        <div style={{ minWidth: 0 }}>
                          <div className="small truncate" style={{ fontWeight: 600 }} title={r.model}>{r.model}</div>
                          <div className="small subtle truncate">{ENGINE_NAMES[r.engine] ?? r.engine}, thinking {r.thinking || "default"}</div>
                        </div>
                        <svg className="chart" height="14" role="img" aria-label={`${r.model}: ${tps(median)} tokens per second`}>
                          <rect className="track" x="0" y="0" width="100%" height="14" rx="4" />
                          <rect data-testid="decode-bar" className={`bar-${r.validity}`} x="0" y="0" width={`${pctWidth}%`} height="14" rx="4" />
                        </svg>
                        <div className="num small" style={{ textAlign: "right", fontWeight: 650 }}>{`${tps(median)} tok/s`}</div>
                      </div>
                    );
                  })}
                </div>
                <div className="legend" style={{ marginTop: 14 }}>
                  <span><i style={{ background: "var(--accent)" }} />Valid run</span>
                  <span><i style={{ background: "var(--warn)" }} />Noisy run</span>
                  <span><i style={{ background: "var(--bad)" }} />Invalid run</span>
                </div>
              </Card>
            )}

            <TableWrap>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 44 }}><span className="sr-only">Compare</span></th>
                    <th>Result</th>
                    <th>Engine</th>
                    <th>Model</th>
                    <th>Suite</th>
                    <th>Thinking</th>
                    <th className="num">Chat decode (tok/s)</th>
                    <th>Verdict</th>
                    <th><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((r) => {
                    const decodeTpsMedian = chatDecode(r);
                    const shareStatus = shareStatuses.get(r.id);
                    const showShare = shareInfo.available && shareInfo.enabled && r.validity !== "invalid" && !shareStatus;
                    const meta = engineMeta(r.engine);
                    return (
                      <tr
                        key={r.id}
                        className={`selectable ${checkedIds.has(r.id) ? "selected" : ""}`}
                        tabIndex={0}
                        onClick={() => handleResultClick(r.id)}
                        onKeyDown={(e) => {
                          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                            e.preventDefault();
                            handleResultClick(r.id);
                          }
                        }}
                      >
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.id} to compare`}
                            checked={checkedIds.has(r.id)}
                            onChange={(e) => {
                              e.stopPropagation();
                              toggleCheck(r.id);
                            }}
                            onClick={(e) => e.stopPropagation()}
                          />
                        </td>
                        <td>
                          <div className="mono small">{r.id}</div>
                          <div className="cell-sub">{r.created_at.slice(0, 16).replace("T", " ")}</div>
                        </td>
                        <td>
                          <div className="cell-flex">
                            <EngineIcon monogram={meta.monogram} color={meta.color} size={24} />
                            <span>{ENGINE_NAMES[r.engine] ?? r.engine}{r.engine_version ? ` ${r.engine_version}` : ""}</span>
                          </div>
                        </td>
                        <td className="cell-main">{r.model}</td>
                        <td>{r.suite}</td>
                        <td><Badge>{r.thinking || "default"}</Badge></td>
                        <td className="num" style={{ fontWeight: 650 }}>{tps(decodeTpsMedian)}</td>
                        <td>
                          <Badge tone={VERDICT_TONE[r.validity] ?? "neutral"} title={r.validity_notes.join("; ") || undefined}>{r.validity}</Badge>
                        </td>
                        <td className="actions">
                          <div className="row">
                            {showShare && (
                              <Button size="sm" icon="share" onClick={(e) => handleShare(r.id, e)}>
                                Share
                              </Button>
                            )}
                            {shareStatus && (
                              <span className="small" style={{ color: shareStatus === "Shared" ? "var(--ok)" : shareStatus === "Already shared" ? "var(--text-2)" : "var(--bad)" }}>
                                {shareStatus}
                              </span>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              icon="trash"
                              aria-label={`Delete result ${r.id}`}
                              title="Delete result"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDelete(r.id);
                              }}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          </div>
        )}
      </Section>

      {showReport && (
        <Drawer
          title={isComparing ? "Comparison" : "Report"}
          subtitle={selectedResultId ?? undefined}
          onClose={() => setReportOpen(false)}
          width={720}
          actions={
            reportText ? (
              <Button size="sm" icon="copy" onClick={() => void navigator.clipboard?.writeText(reportText)}>
                Copy Markdown
              </Button>
            ) : undefined
          }
        >
          {reportText ? (
            <pre className="markdown">{reportText}</pre>
          ) : (
            <p className="muted"><Icon name="refresh" size={14} className="spin" /> Building the report</p>
          )}
        </Drawer>
      )}
    </div>
  );
}
