import { t } from "../../lib/i18n";
import type { FitEstimate, GgufInfo } from "../../lib/api";
import { bytes } from "../../lib/format";
import { Badge } from "../ui";

// Breakdown of a fit estimate: KV cache, recurrent state, the GPU memory it was measured
// against, and the notes on hybrid attention and unified memory.
export default function FitDetails({ estimate, info }: { estimate: FitEstimate; info: GgufInfo | null }) {
  const interval = info?.full_attention_interval ?? null;
  const perLayer = info?.head_count_kv_per_layer ?? null;
  const hybrid = (interval !== null && interval > 1) || (perLayer?.some((h) => h === 0) ?? false);
  return (
    <div className="fit-details stack" style={{ gap: 6 }}>
      <p className="small subtle num">
        {t("KV cache {kv_cache_bytes}", { kv_cache_bytes: bytes(estimate.kv_cache_bytes) })}
        {estimate.recurrent_state_bytes ? t(" · recurrent state {recurrent_state_bytes}", { recurrent_state_bytes: bytes(estimate.recurrent_state_bytes) }) : ""}
        {estimate.vram_bytes ? t(" · GPU memory {vram_bytes}", { vram_bytes: bytes(estimate.vram_bytes) }) : ""}
      </p>
      {hybrid && <div><Badge tone="accent">{t("hybrid attention")}</Badge></div>}
      {(estimate.notes ?? []).map((n) => (
        <p key={n} className="small muted">
          {n}
        </p>
      ))}
    </div>
  );
}
