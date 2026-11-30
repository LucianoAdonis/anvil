import { useEffect, useState } from "react";
import { api, CommunityResult } from "../lib/api";
import { tps, errorText } from "../lib/format";
import { ENGINE_NAMES } from "../lib/api";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { Badge, Button, EmptyState, Icon, Notice, PageHeader, Skeleton, TableWrap } from "../components/ui";

export default function Community() {
  const [results, setResults] = useState<CommunityResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    loadResults(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadResults(model: string | null) {
    setLoading(true);
    try {
      setError(null);
      const data = await api.communityResults(model);
      setResults(data);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    loadResults(modelFilter || null);
  }

  const sorted = results ? [...results].sort((a, b) => {
    const aTps = a.chatDecodeTps ?? -1;
    const bTps = b.chatDecodeTps ?? -1;
    return bTps - aTps;
  }) : [];
  const fastest = sorted[0]?.chatDecodeTps ?? 0;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Measure"
        title="Community"
        description="Results other Anvil users chose to share. Compare like with like: same model, suite and thinking state."
        actions={
          <form onSubmit={handleSubmit} className="row" style={{ flexWrap: "nowrap" }}>
            <div className="search" style={{ minWidth: 260 }}>
              <Icon name="search" size={16} />
              <input
                type="text"
                aria-label="Model filter"
                value={modelFilter}
                onChange={(e) => setModelFilter(e.target.value)}
                placeholder="Filter by model, such as qwen3.6"
              />
            </div>
            <Button type="submit" variant="primary" loading={loading}>Search</Button>
          </form>
        }
      />

      {error && <Notice tone="error">{error}</Notice>}

      {results === null && !error ? (
        <div className="stack" role="status" aria-label="Loading shared results">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} height={44} style={{ borderRadius: 9 }} />)}
        </div>
      ) : !results || results.length === 0 ? (
        <EmptyState icon="community" title="No shared results yet">
          Turn on sharing in Settings, then use Share on a valid benchmark result.
        </EmptyState>
      ) : (
        <TableWrap>
          <table>
            <thead>
              <tr>
                <th className="num" style={{ width: 40 }}>#</th>
                <th>Model</th>
                <th>Engine</th>
                <th>Hardware</th>
                <th>Suite</th>
                <th>Thinking</th>
                <th className="num" style={{ minWidth: 150 }}>Chat decode tok/s</th>
                <th>Verdict</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((r, i) => {
                const meta = engineMeta(r.engine);
                return (
                  <tr key={r._id}>
                    <td className="num subtle">{i + 1}</td>
                    <td className="cell-main" style={{ whiteSpace: "nowrap" }}>{r.model}</td>
                    <td>
                      <div className="cell-flex" style={{ whiteSpace: "nowrap" }}>
                        <EngineIcon monogram={meta.monogram} color={meta.color} size={24} />
                        <span>
                          {ENGINE_NAMES[r.engine as keyof typeof ENGINE_NAMES] || r.engine}
                          {r.engineVersion ? <span className="subtle"> {r.engineVersion}</span> : null}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="cell-main">
                        {r.hardware?.gpus.length
                          ? r.hardware.gpus.map((gpu: string, idx: number) => (
                              <span key={idx}>{idx > 0 ? " + " : ""}<span>{gpu}</span></span>
                            ))
                          : "n/a"}
                      </div>
                      <div className="cell-sub">
                        {r.hardware?.cpu || "CPU n/a"}
                        {r.hardware?.ram_gb != null ? ` · ${r.hardware.ram_gb} GB RAM` : ""}
                        {r.hardware?.vram_gb != null ? ` · ${r.hardware.vram_gb} GB VRAM` : ""}
                      </div>
                    </td>
                    <td>{r.suite}</td>
                    <td><Badge tone={r.thinking === "off" ? "accent" : "neutral"}>{r.thinking}</Badge></td>
                    <td className="num">
                      <div style={{ display: "flex", alignItems: "center", gap: 10, justifyContent: "flex-end" }}>
                        <svg width="64" height="6" aria-hidden="true" style={{ flex: "none" }}>
                          <rect width="64" height="6" rx="3" fill="var(--sunken)" />
                          <rect width={fastest > 0 && r.chatDecodeTps != null ? (r.chatDecodeTps / fastest) * 64 : 0} height="6" rx="3" fill="var(--accent)" />
                        </svg>
                        <span style={{ fontWeight: 650 }}>{tps(r.chatDecodeTps)}</span>
                      </div>
                    </td>
                    <td>
                      <Badge tone={r.validity === "valid" ? "ok" : "warn"}>{r.validity}</Badge>
                    </td>
                    <td className="num small muted" style={{ whiteSpace: "nowrap" }}>{r.createdAt.slice(0, 10)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
    </div>
  );
}
