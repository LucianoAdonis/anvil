import type { Tone } from "./Badge";

/** A thin progress meter. Pass `value` null for an indeterminate bar. */
export function ProgressBar({ value, max = 1, label, tone, size }: { value: number | null; max?: number; label: string; tone?: Exclude<Tone, "neutral" | "accent">; size?: "lg" }) {
  const pct = value == null || max <= 0 ? null : Math.max(0, Math.min(100, (value / max) * 100));
  const cls = ["progress", tone, size, pct == null && "indeterminate"].filter(Boolean).join(" ");
  return (
    <div
      className={cls}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct == null ? undefined : Math.round(pct)}
    >
      <span style={{ width: `${pct ?? 0}%` }} />
    </div>
  );
}
