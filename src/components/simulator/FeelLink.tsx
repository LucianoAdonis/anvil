// A small "What does this feel like?" link that opens the speed guide on the Speed simulator page
// with the given speeds already on the sliders.
import { useExperience } from "../../lib/experience";
import { useGoTo } from "../../lib/nav";
import { feelIntent } from "../../lib/simulator";
import type { BenchResult } from "../../lib/api";
import { t } from "../../lib/i18n";

export function FeelLink({ decode, prefill, label = t("What does this feel like?") }: { decode: number; prefill?: number | null; label?: string }) {
  const goTo = useGoTo();
  // Experts read tok/s as it is; the speed guide is hidden for them.
  const { showGuidance } = useExperience();
  if (!(decode > 0) || !showGuidance) return null;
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
