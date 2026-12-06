import { tps } from "../../lib/format";
import type { Timing } from "../../lib/timing";

/**
 * The gap to the fastest like-for-like run, in tokens per second, as a timing screen shows the
 * interval to the leader: "Best" on the fastest run, "−12.4" behind it, nothing when there is no
 * race (a lone run, unlike runs, or an invalid or noisy result).
 */
export function ToBest({ t, posted = false }: { t: Timing | undefined; posted?: boolean }) {
  if (!t?.mark || t.gap == null) return null;
  const cls = posted ? "posted" : undefined;
  if (t.mark === "best") return <span className={cls ? `t-best ${cls}` : "t-best"}>Best</span>;
  return <span className={cls}>{`−${tps(t.gap)}`}</span>;
}
