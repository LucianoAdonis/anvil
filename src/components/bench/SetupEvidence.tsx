import type { BenchResult, GpuTimeline } from "../../lib/api";
import { energyText, secondsText, wattsText } from "../../lib/card";
import { gibFromMib } from "../../lib/format";
import { TableWrap } from "../ui";
import { SetupDiff } from "./RepeatTest";
import { msg, t } from "../../lib/i18n";

type Pair = { a: BenchResult; b: BenchResult };

const samplerNames = { temperature: msg("Temperature"), top_k: msg("Top K"), top_p: msg("Top P"), min_p: msg("Min P"), repeat_penalty: msg("Repeat penalty") };

function Samplers({ a, b }: Pair) {
  const set = (Object.keys(samplerNames) as (keyof typeof samplerNames)[]).filter((key) => a.profile?.[key] != null || b.profile?.[key] != null);
  if (!set.length) return null;
  return (
    <>
      <TableWrap>
        <table aria-label={t("Saved sampler settings")} className="repeat-setup">
          <thead><tr><th>{t("Sampler")}</th><th>A</th><th>B</th></tr></thead>
          <tbody>
            {set.map((k) => <tr key={k}>
              <th scope="row">{t(samplerNames[k])}</th>
              <td>{a.profile?.[k] ?? t("Not set")}</td><td>{b.profile?.[k] ?? t("Not set")}</td>
            </tr>)}
          </tbody>
        </table>
      </TableWrap>
      <p className="small muted">{t("These are saved profile values. The server may apply defaults or ignore a requested sampler.")}</p>
    </>
  );
}

export function SetupEvidence({ a, b, repeat }: Pair & { repeat: boolean }) {
  const settings = (
    <div className="stack">
      <SetupDiff baseline={a} current={b} ordinary={!repeat} />
      {a.engine !== b.engine && <p className="small muted">{t("Context can refer to a loaded model, a slot or one request, depending on the engine.")}</p>}
      <Samplers a={a} b={b} />
    </div>
  );
  return repeat ? settings : <details><summary>{t("Compare settings")}</summary>{settings}</details>;
}

const readings: [string, (gpu: GpuTimeline) => string | null][] = [
  [msg("Peak VRAM"), (g) => g.vram_total_mb > 0 ? `${t("{vram_peak_mb} of {vram_total_mb} GiB", { vram_peak_mb: gibFromMib(g.vram_peak_mb), vram_total_mb: gibFromMib(g.vram_total_mb) })}${g.spill_risk ? ` · ${t("spill risk")}` : ""}` : null],
  [msg("Mean utilization"), (g) => g.utilization_mean_pct == null ? null : `${Math.round(g.utilization_mean_pct)}%`],
  [msg("Peak temperature"), (g) => g.temperature_max_c == null ? null : `${g.temperature_max_c} °C`],
  [msg("Sampled peak draw"), (g) => g.power_max_w == null ? null : wattsText(g.power_max_w)],
  [msg("Mean power draw"), (g) => g.power ? wattsText(g.power.mean_w) : null],
  [msg("Estimated energy"), (g) => g.power ? energyText(g.power.energy_wh) : null],
  [msg("Power coverage"), (g) => g.power ? secondsText(g.power.seconds) + (g.power.partial ? ` ${t("· gaps excluded")}` : "") : null],
];

export function GpuEvidence({ a, b }: Pair) {
  if (!a.gpu && !b.gpu) return null;
  return (
    <details>
      <summary>{t("Compare GPU readings")}</summary>
      <TableWrap>
        <table aria-label={t("GPU readings")} className="repeat-setup">
          <thead><tr><th>{t("Reading")}</th><th>A</th><th>B</th></tr></thead>
          <tbody>
            {readings.map(([label, get]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {[a, b].map((r) => <td key={r.id}>{(r.gpu && get(r.gpu)) ?? t("Not recorded")}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      <p className="small muted">{t("Energy covers sampled intervals on one GPU, including other workloads. Differences in coverage or run length can change these totals.")}</p>
    </details>
  );
}
