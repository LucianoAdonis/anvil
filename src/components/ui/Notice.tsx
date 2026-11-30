import type { ReactNode } from "react";
import { Icon } from "./Icon";

/** An inline message. Errors use role alert so they are announced. */
export function Notice({ tone = "info", children }: { tone?: "info" | "error" | "success" | "warn"; children: ReactNode }) {
  const icon = tone === "error" || tone === "warn" ? "alert" : tone === "success" ? "check" : "info";
  return (
    <div className={`notice${tone === "info" ? "" : ` ${tone}`}`} role={tone === "error" ? "alert" : undefined}>
      <Icon name={icon} size={16} />
      <div className="notice-body">{children}</div>
    </div>
  );
}
