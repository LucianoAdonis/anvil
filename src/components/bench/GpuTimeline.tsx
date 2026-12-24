// The GPU readings taken during a run: VRAM and utilization over time, with the spill flag.
import type { GpuTimeline as Timeline } from "../../lib/api";
import { energyText, secondsText, wattsText } from "../../lib/card";
import { LineChart } from "./charts";
import { HelpTip } from "../help/HelpTip";
import { Badge } from "../ui";

export default function GpuTimeline({ gpu }: { gpu: Timeline }) {
  const totalGb = gpu.vram_total_mb / 1024;
  const power = gpu.power;
  return (
    <section className="card gpu-timeline">
      <h3>GPU during the run</h3>
      <div className="row">
        <span>VRAM peak {(gpu.vram_peak_mb / 1024).toFixed(1)} of {totalGb.toFixed(1)} GiB ({Math.round(gpu.vram_peak_fraction * 100)}%)</span>
        {gpu.utilization_mean_pct != null && <span className="muted">utilization {Math.round(gpu.utilization_mean_pct)}% on average</span>}
        {gpu.temperature_max_c != null && <span className="muted">up to {gpu.temperature_max_c} C</span>}
        {gpu.spill_risk ? <Badge tone="bad" dot>VRAM near full: spill risk</Badge> : <Badge tone="ok" dot>VRAM headroom</Badge>}
      </div>
      {power || gpu.power_max_w != null ? (
        <>
          <dl className="power-summary" aria-label="Local GPU power">
            {power && <div><dt>Average draw</dt><dd>{wattsText(power.mean_w)}</dd></div>}
            {gpu.power_max_w != null && <div><dt>Sampled peak</dt><dd>{wattsText(gpu.power_max_w)}</dd></div>}
            {power && <>
              <div><dt>Estimated energy <HelpTip term="gpu-power" /></dt><dd>{energyText(power.energy_wh)}</dd></div>
              <div><dt>Time sampled</dt><dd>{secondsText(power.seconds)}</dd></div>
            </>}
          </dl>
          <p className="small muted">One local GPU, including other workloads. CPU and other components are excluded.{" "}
            {!power ? "Too few consecutive readings to estimate energy." : power.partial ? "Gaps in sampling are excluded." : "Energy covers only the sampled interval."}</p>
        </>
      ) : <p className="small muted">GPU power was unavailable during this run.</p>}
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
