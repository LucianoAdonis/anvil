import { useState, useEffect } from "react";
import { api } from "../lib/api";
import type { HardwareInfo } from "../lib/api";
import { bytes, errorText } from "../lib/format";

export default function Hardware() {
  const [info, setInfo] = useState<HardwareInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.hardware();
      setInfo(data);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <div>
      <h1>Hardware</h1>
      <div className="toolbar">
        <button onClick={load} disabled={loading}>Refresh</button>
      </div>

      {loading && !info && (
        <div className="notice" role="status">Reading this machine...</div>
      )}

      {error && (
        <div className="notice error">{error}</div>
      )}

      {info && !error && (
        <>
          <div className="cards">
            <div className="card">
              <h3>CPU</h3>
              <div className="big mono">{info.cpu_brand}</div>
              <div className="muted">{info.cpu_cores} cores, {info.cpu_threads} threads</div>
            </div>

            <div className="card">
              <h3>Memory</h3>
              <div className="big mono">{bytes(info.ram_total_bytes)} total</div>
              <div className="muted">{bytes(info.ram_available_bytes)} available</div>
            </div>

            <div className="card">
              <h3>OS</h3>
              <div className="big mono">{info.os}</div>
              {info.os_version && (
                <div className="muted">{info.os_version}</div>
              )}
            </div>
          </div>

          <h2>GPUs</h2>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>VRAM</th>
                <th>In use</th>
                <th>Driver</th>
                <th>Load</th>
                <th>Temp</th>
              </tr>
            </thead>
            <tbody>
              {info.gpus.map((gpu, idx) => (
                <tr key={idx}>
                  <td>{gpu.name}</td>
                  <td className="num mono">{gpu.vram_total_mb} MiB</td>
                  <td className="num mono">{gpu.vram_used_mb != null ? `${gpu.vram_used_mb} MiB` : "n/a"}</td>
                  <td>{gpu.driver ?? "n/a"}</td>
                  <td className="num mono">{gpu.utilization_pct != null ? `${Math.round(gpu.utilization_pct)}%` : "n/a"}</td>
                  <td className="num mono">{gpu.temperature_c != null ? `${gpu.temperature_c} C` : "n/a"}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h2>Disks</h2>
          <table>
            <thead>
              <tr>
                <th>Mount</th>
                <th>Type</th>
                <th>Size</th>
                <th>Free</th>
              </tr>
            </thead>
            <tbody>
              {info.disks.map((disk, idx) => (
                <tr key={idx}>
                  <td className="mono">{disk.mount}</td>
                  <td>{disk.kind}</td>
                  <td className="num mono">{bytes(disk.total_bytes)}</td>
                  <td className="num mono">{bytes(disk.available_bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
