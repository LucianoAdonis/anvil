// A small "What does this feel like?" link that opens the speed guide on the Speed simulator page
// with the given speeds already on the sliders.
import { useGoTo } from "../../lib/nav";
import { feelIntent } from "../../lib/simulator";
import type { BenchResult } from "../../lib/api";

export function FeelLink({ decode, prefill, label = "What does this feel like?" }: { decode: number; prefill?: number | null; label?: string }) {
  const goTo = useGoTo();
  if (!(decode > 0)) return null;
  return (
    <button type="button" className="link-button small" onClick={() => goTo("simulator", feelIntent(decode, prefill))}>
      {label}
    </button>
  );
}

/** The link for one benchmark result: its single-request decode and prefill medians. */
export function ResultFeelLink({ result }: { result: BenchResult }) {
  const s = result.scenarios.find((x) => x.concurrency === 1 && x.decode_tps.median > 0);
  if (!s) return null;
  return <FeelLink decode={s.decode_tps.median} prefill={s.prefill_tps.median > 0 ? s.prefill_tps.median : null} />;
}
