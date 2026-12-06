// The GPU readings taken during a run: VRAM and utilization over time, with the spill flag.
import type { GpuTimeline as Timeline } from "../../lib/api";
import { LineChart } from "./charts";
import { Badge } from "../ui";

export default function GpuTimeline({ gpu }: { gpu: Timeline }) {
  const totalGb = gpu.vram_total_mb / 1024;
  return (
    <section className="card gpu-timeline">
      <h3>GPU during the run</h3>
      <div className="row">
        <span>VRAM peak {(gpu.vram_peak_mb / 1024).toFixed(1)} of {totalGb.toFixed(1)} GiB ({Math.round(gpu.vram_peak_fraction * 100)}%)</span>
        {gpu.utilization_mean_pct != null && <span className="muted">utilization {Math.round(gpu.utilization_mean_pct)}% on average</span>}
        {gpu.temperature_max_c != null && <span className="muted">up to {gpu.temperature_max_c} C</span>}
        {gpu.power_max_w != null && <span className="muted">up to {Math.round(gpu.power_max_w)} W</span>}
        {gpu.spill_risk ? <Badge tone="bad" dot>VRAM near full: spill risk</Badge> : <Badge tone="ok" dot>VRAM headroom</Badge>}
      </div>
      {gpu.samples.length > 1 && (
        <LineChart
          title="VRAM and utilization over time"
          xLabel="seconds"
          yLabel="% of card / % busy"
          series={[
            { name: "VRAM used %", points: gpu.samples.map((s) => ({ x: Math.round(s.t_s), y: s.vram_total_mb > 0 ? (100 * s.vram_used_mb) / s.vram_total_mb : 0 })) },
            { name: "GPU busy %", points: gpu.samples.filter((s) => s.utilization_pct != null).map((s) => ({ x: Math.round(s.t_s), y: s.utilization_pct ?? 0 })) },
          ]}
        />
      )}
      {gpu.notes.map((n) => (
        <p key={n} className="muted">{n}</p>
      ))}
    </section>
  );
}
