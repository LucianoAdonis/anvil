// Live progress of a running job: phase, a progress bar, the GPU as it is now, and the log.
import type { GpuSample } from "../../lib/api";
import { Sparkline } from "./charts";

export interface LiveState {
  phase: string | null;
  fraction: number | null;
  gpu: GpuSample[];
}

export const EMPTY_LIVE: LiveState = { phase: null, fraction: null, gpu: [] };

export default function LiveProgress({ live, lines }: { live: LiveState; lines: string[] }) {
  const last = live.gpu[live.gpu.length - 1];
  const vramPct = last && last.vram_total_mb > 0 ? (100 * last.vram_used_mb) / last.vram_total_mb : null;
  return (
    <div className="live-progress">
      {live.phase && <div className="muted">{live.phase}</div>}
      {live.fraction != null && (
        <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(live.fraction * 100)}>
          <span style={{ width: `${Math.round(live.fraction * 100)}%` }} />
        </div>
      )}
      {last && (
        <div className="row" aria-label="GPU now">
          <span className="muted">GPU</span>
          <span className="mono">VRAM {(last.vram_used_mb / 1024).toFixed(1)}/{(last.vram_total_mb / 1024).toFixed(1)} GB</span>
          {last.utilization_pct != null && <span className="mono">{last.utilization_pct}% busy</span>}
          {last.temperature_c != null && <span className="mono">{last.temperature_c} C</span>}
          {vramPct != null && vramPct >= 95 && <span className="pill bad">VRAM near full</span>}
          <Sparkline label="GPU utilization" max={100} values={live.gpu.map((s) => s.utilization_pct ?? 0)} />
        </div>
      )}
      {lines.length > 0 && (
        <pre className="log" style={{ marginTop: "8px" }}>
          {lines.join("\n")}
        </pre>
      )}
    </div>
  );
}
