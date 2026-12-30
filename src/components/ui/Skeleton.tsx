import { t } from "../../lib/i18n";
import type { CSSProperties } from "react";

export function Skeleton({ width = "100%", height = 12, style }: { width?: number | string; height?: number; style?: CSSProperties }) {
  return <span className="skeleton" aria-hidden="true" style={{ width, height, ...style }} />;
}

/** Placeholder cards shown while a page loads. */
export function SkeletonCards({ count = 3, lines = 3, label = t("Loading") }: { count?: number; lines?: number; label?: string }) {
  return (
    <div className="grid-cards" role="status" aria-label={label}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="card skeleton-card">
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <Skeleton width={44} height={44} />
            <div style={{ flex: 1, display: "grid", gap: 8 }}>
              <Skeleton width="55%" height={14} />
              <Skeleton width="80%" />
            </div>
          </div>
          {Array.from({ length: lines }, (_, j) => (
            <Skeleton key={j} width={`${90 - j * 15}%`} />
          ))}
        </div>
      ))}
    </div>
  );
}
