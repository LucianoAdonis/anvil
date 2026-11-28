import { useEffect, useState } from "react";
import { api, CommunityResult } from "../lib/api";
import { tps, errorText } from "../lib/format";
import { ENGINE_NAMES } from "../lib/api";

export default function Community() {
  const [results, setResults] = useState<CommunityResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState("");

  useEffect(() => {
    loadResults(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadResults(model: string | null) {
    try {
      setError(null);
      const data = await api.communityResults(model);
      setResults(data);
    } catch (e) {
      setError(errorText(e));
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

  return (
    <div>
      <h1>Community</h1>
      <p className="lead">Results other Anvil users chose to share. Compare like with like: same model, suite and thinking state.</p>

      <form onSubmit={handleSubmit} className="toolbar form" style={{ gridTemplateColumns: "auto 1fr auto", maxWidth: "400px" }}>
        <label>
          Model
          <input
            type="text"
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value)}
            placeholder="Filter by model..."
          />
        </label>
        <button type="submit" className="primary">Search</button>
      </form>

      {error && (
        <div className="notice error">{error}</div>
      )}

      {!results || results.length === 0 ? (
        <p>No shared results yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Model</th>
              <th>Engine</th>
              <th>GPU</th>
              <th>CPU</th>
              <th>RAM</th>
              <th>Suite</th>
              <th>Thinking</th>
              <th className="num">Chat decode tok/s</th>
              <th>Verdict</th>
              <th>Date</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r._id}>
                <td>{r.model}</td>
                <td>
                  {ENGINE_NAMES[r.engine as keyof typeof ENGINE_NAMES] || r.engine}
                  {r.engineVersion ? ` (${r.engineVersion})` : ""}
                </td>
                <td>
                  {r.hardware?.gpus.map((gpu: string, idx: number) => (
                    <span key={idx}>{gpu}{idx < r.hardware!.gpus.length - 1 ? " + " : ""}</span>
                  )) || "n/a"}
                </td>
                <td>{r.hardware?.cpu || "n/a"}</td>
                <td className="num">{r.hardware?.ram_gb != null ? `${r.hardware.ram_gb} GB` : "n/a"}</td>
                <td>{r.suite}</td>
                <td><span className={`pill ${r.thinking === "off" || r.thinking === "on" ? "" : ""}`}>{r.thinking}</span></td>
                <td className="num mono">{tps(r.chatDecodeTps)}</td>
                <td>
                  <span className={`pill ${r.validity === "valid" ? "ok" : "warn"}`}>
                    {r.validity}
                  </span>
                </td>
                <td>{r.createdAt.slice(0, 10)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
