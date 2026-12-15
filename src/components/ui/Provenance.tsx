import type { ReactNode } from "react";
import type { Evidence } from "../../lib/api";

/** Where a figure comes from, as a tag whose border says it (DESIGN.md, the simulator's tags):
 *  measured = solid, reported = dotted, estimate or rule of thumb = dashed, default = plain.
 *  It never borrows the ok/warn state marks: provenance is not a state. */
export type ProvenanceKind = "measured" | "reported" | "estimate" | "default";

export function Provenance({ kind, title, children }: { kind: ProvenanceKind; title?: string; children: ReactNode }) {
  return <span className={`sim-tag ${kind}`} title={title}>{children}</span>;
}

/** The evidence behind an Optimize or upgrade-advisor line, one definition for both. */
export const EVIDENCE: Record<Evidence, { label: string; kind: ProvenanceKind; title: string }> = {
  measured: { label: "Measured", kind: "measured", title: "Measured on the Anvil author's RTX 5090 PC, not on this PC; the reason gives the date and run count" },
  estimate: { label: "Estimate", kind: "estimate", title: "Computed from the GGUF header and your hardware" },
  rule_of_thumb: { label: "Rule of thumb", kind: "estimate", title: "Common practice, not measured on the author's PC" },
  engine_default: { label: "Engine default", kind: "default", title: "The engine's own default, kept on purpose" },
};

export function EvidenceTag({ evidence }: { evidence: Evidence }) {
  const e = EVIDENCE[evidence];
  return <Provenance kind={e.kind} title={e.title}>{e.label}</Provenance>;
}
