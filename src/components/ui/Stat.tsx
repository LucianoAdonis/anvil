import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

/** A metric tile: label, big tabular number, unit and a hint line. */
export function Stat({ label, value, unit, hint, icon, tone, children }: {
  label: string;
  value: ReactNode;
  unit?: string;
  hint?: ReactNode;
  icon?: IconName;
  tone?: "ok" | "warn" | "bad";
  children?: ReactNode;
}) {
  return (
    <div className="card stat">
      <div className="stat-top">
        {icon && (
          <span className={`stat-icon${tone ? ` ${tone}` : ""}`}>
            <Icon name={icon} size={15} />
          </span>
        )}
        <span>{label}</span>
      </div>
      <div className="stat-value">
        {value}
        {unit && <span className="stat-unit">{unit}</span>}
      </div>
      {hint && <div className="stat-hint">{hint}</div>}
      {children}
    </div>
  );
}
