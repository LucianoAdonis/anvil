import type { ReactNode } from "react";

export type Tone = "ok" | "warn" | "bad" | "neutral" | "accent";

/** A status pill. `dot` adds a leading status dot. */
export function Badge({ tone = "neutral", dot = false, children, title }: { tone?: Tone; dot?: boolean; children: ReactNode; title?: string }) {
  return (
    <span className={`pill${tone === "neutral" ? "" : ` ${tone}`}`} title={title}>
      {dot && <span className="dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

/** A compact monospace tag, for quants, ids and versions. */
export function Chip({ children, accent = false, title }: { children: ReactNode; accent?: boolean; title?: string }) {
  return (
    <span className={`chip${accent ? " accent" : ""}`} title={title}>
      {children}
    </span>
  );
}
