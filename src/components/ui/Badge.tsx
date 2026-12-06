import type { ReactNode } from "react";

export type Tone = "ok" | "warn" | "bad" | "neutral" | "accent";

const STATES = new Set<Tone>(["ok", "warn", "bad"]);

/**
 * A tag. A state (ok, warn, bad) is a square mark in its colour and a word, with no box; any other
 * tone is an outlined tag. `dot` adds a hollow mark to a neutral or accent tag.
 */
export function Badge({ tone = "neutral", dot = false, children, title }: { tone?: Tone; dot?: boolean; children: ReactNode; title?: string }) {
  const state = STATES.has(tone);
  return (
    <span className={`pill${tone === "neutral" ? "" : ` ${tone}`}`} title={title}>
      {(state || dot) && <span className={`dot${state ? ` ${tone}` : ""}`} aria-hidden="true" />}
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
