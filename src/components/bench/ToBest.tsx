import { t } from "../../lib/i18n";
import { tps } from "../../lib/format";
import type { Timing } from "../../lib/timing";

/**
 * The gap to the fastest like-for-like run, in tokens per second, as a timing screen shows the
 * interval to the leader: "Best" on the fastest run, "−12.4" behind it, nothing when there is no
 * race (a lone run, unlike runs, or an invalid or noisy result).
 */
export function ToBest({ t: timing, posted = false }: { t: Timing | undefined; posted?: boolean }) {
  if (!timing?.mark || timing.gap == null) return null;
  const cls = posted ? "posted" : undefined;
  if (timing.mark === "best") return <span className={cls ? `t-best ${cls}` : "t-best"}>{t("Best")}</span>;
  return <span className={cls}>{`−${tps(timing.gap)}`}</span>;
}
