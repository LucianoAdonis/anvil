import type { ReactNode } from "react";

/**
 * One reading in a ruled strip of figures (put several in a `.grid-tiles`): a caps label, the
 * figure in the tabular face with its unit, and a hint line. `tone` puts a state mark (ok, warn,
 * bad) before the hint.
 */
export function Stat({ label, value, unit, hint, tone, text, children }: {
  label: string;
  /** The value is a name, not a measurement (a CPU model, an OS): set in the sans, not the figure face. */
  text?: boolean;
  value: ReactNode;
  unit?: string;
  hint?: ReactNode;
  tone?: "ok" | "warn" | "bad";
  children?: ReactNode;
}) {
  return (
    <div className="stat">
      <div className="stat-top">{label}</div>
      <div className={`stat-value${text ? " stat-text" : ""}`}>
        {value}
        {/* The space keeps "128 GB" whole for screen readers and copy. */}
        {unit && <span className="stat-unit">{` ${unit}`}</span>}
      </div>
      {hint && (
        <div className="stat-hint">
          {tone && <span className={`dot ${tone}`} aria-hidden="true" />}
          {hint}
        </div>
      )}
      {children}
    </div>
  );
}
