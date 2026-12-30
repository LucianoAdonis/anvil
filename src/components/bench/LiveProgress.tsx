// Live progress of a running job: phase, a progress bar, the GPU as it is now, and the log.
import type { GpuSample } from "../../lib/api";
import { Sparkline } from "./charts";
import { Badge, ProgressBar } from "../ui";
import { t } from "../../lib/i18n";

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
    <div className="live-progress stack" style={{ gap: 10 }}>
      {live.phase && <div className="small muted">{live.phase}</div>}
      {live.fraction != null && <ProgressBar label={t("Benchmark progress")} value={live.fraction} size="lg" />}
      {last && (
        <div className="row gpu-now small" aria-label={t("GPU now")}>
          <span className="subtle">GPU</span>
          <span className="mono">VRAM {(last.vram_used_mb / 1024).toFixed(1)}/{(last.vram_total_mb / 1024).toFixed(1)} GiB</span>
          {last.utilization_pct != null && <span className="mono">{t("{utilization_pct}% busy", { utilization_pct: last.utilization_pct })}</span>}
          {last.power_w != null && Number.isFinite(last.power_w) && last.power_w >= 0 && <span className="mono">{Math.round(last.power_w)} W</span>}
          {last.temperature_c != null && <span className="mono">{last.temperature_c} C</span>}
          {vramPct != null && vramPct >= 95 && <Badge tone="bad" dot>{t("VRAM near full")}</Badge>}
          <Sparkline label={t("GPU utilization")} max={100} values={live.gpu.map((s) => s.utilization_pct ?? 0)} />
        </div>
      )}
      {lines.length > 0 && (
        <pre className="console" style={{ maxHeight: 220 }}>
          {lines.join("\n")}
        </pre>
      )}
    </div>
  );
}
