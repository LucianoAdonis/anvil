// The GPU readings taken during a run: VRAM and utilization over time, with the spill flag.
import type { GpuTimeline as Timeline } from "../../lib/api";
import { energyText, secondsText, wattsText } from "../../lib/card";
import { LineChart } from "./charts";
import { HelpTip } from "../help/HelpTip";
import { Badge } from "../ui";
import { t } from "../../lib/i18n";

export default function GpuTimeline({ gpu }: { gpu: Timeline }) {
  const totalGb = gpu.vram_total_mb / 1024;
  const power = gpu.power;
  return (
    <section className="card gpu-timeline">
      <h3>{t("GPU during the run")}</h3>
      <div className="row">
        <span>{t("VRAM peak {vram_peak_mb} of {totalGb} GiB ({vram_peak_fraction}%)", { vram_peak_mb: (gpu.vram_peak_mb / 1024).toFixed(1), totalGb: totalGb.toFixed(1), vram_peak_fraction: Math.round(gpu.vram_peak_fraction * 100) })}</span>
        {gpu.utilization_mean_pct != null && <span className="muted">{t("utilization {value}% on average", { value: Math.round(gpu.utilization_mean_pct) })}</span>}
        {gpu.temperature_max_c != null && <span className="muted">{t("up to {temperature_max_c} C", { temperature_max_c: gpu.temperature_max_c })}</span>}
        {gpu.spill_risk ? <Badge tone="bad" dot>{t("VRAM near full: spill risk")}</Badge> : <Badge tone="ok" dot>{t("VRAM headroom")}</Badge>}
      </div>
      {power || gpu.power_max_w != null ? (
        <>
          <dl className="power-summary" aria-label={t("Local GPU power")}>
            {power && <div><dt>{t("Average draw")}</dt><dd>{wattsText(power.mean_w)}</dd></div>}
            {gpu.power_max_w != null && <div><dt>{t("Sampled peak")}</dt><dd>{wattsText(gpu.power_max_w)}</dd></div>}
            {power && <>
              <div><dt>{t("Estimated energy")}{" "}<HelpTip term="gpu-power" /></dt><dd>{energyText(power.energy_wh)}</dd></div>
              <div><dt>{t("Time sampled")}</dt><dd>{secondsText(power.seconds)}</dd></div>
            </>}
          </dl>
          <p className="small muted">
            {t("One local GPU, including other workloads. CPU and other components are excluded. {value}", { value: !power ? t("Too few consecutive readings to estimate energy.") : power.partial ? t("Gaps in sampling are excluded.") : t("Energy covers only the sampled interval.") })}
          </p>
        </>
      ) : <p className="small muted">{t("GPU power was unavailable during this run.")}</p>}
      {gpu.samples.length > 1 && (
        <LineChart
          title={t("VRAM and utilization over time")}
          xLabel="seconds"
          yLabel="% of card / % busy"
          series={[
            { name: t("VRAM used %"), points: gpu.samples.map((s) => ({ x: Math.round(s.t_s), y: s.vram_total_mb > 0 ? (100 * s.vram_used_mb) / s.vram_total_mb : 0 })) },
            { name: t("GPU busy %"), points: gpu.samples.filter((s) => s.utilization_pct != null).map((s) => ({ x: Math.round(s.t_s), y: s.utilization_pct ?? 0 })) },
          ]}
        />
      )}
      {gpu.notes.map((n) => (
        <p key={n} className="muted">{n}</p>
      ))}
    </section>
  );
}
