// The PC view on the Hardware page (issue #18): a 3D model built from detected parts when WebGL
// works, and an annotated diagram otherwise (or when the user picks it).
import { Component, lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import type { HardwareInfo, MachineDetails, StorageDrive, UpgradeSuggestion } from "../../lib/api";
import { THEME_EVENT } from "../../lib/theme";
import { Badge, Card, CardHeader, Icon, SegmentedControl, Skeleton } from "../ui";
import { buildParts, webglAvailable, type PcPart } from "./pcParts";

const PcView3D = lazy(() => import("./PcView3D"));

function isDark(): boolean {
  const t = document.documentElement.dataset.theme;
  if (t === "dark") return true;
  if (t === "light") return false;
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Falls back to the diagram if the 3D chunk or the WebGL context fails. */
class Fallback extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const KIND_LABEL: Record<PcPart["kind"], string> = {
  case: "Case", board: "Board", cpu: "CPU", soc: "Chip", ram: "Memory", ram_empty: "Memory", gpu: "GPU", m2: "M.2 drive", sata: "Drive", psu: "Power",
};

/** The 2D version: every part with its detail, flagged ones marked. */
export function PcDiagram({ parts }: { parts: PcPart[] }) {
  const shown = parts.filter((p) => p.kind !== "case" && p.kind !== "board");
  return (
    <ul className="pc-diagram" aria-label="Parts of this PC" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
      {shown.map((p) => (
        <li key={p.id} className={`pc-part${p.kind === "ram_empty" ? " ghost" : ""}`} style={{ border: "1px solid var(--border, #d0d4da)", borderRadius: 10, padding: "8px 10px", opacity: p.kind === "ram_empty" ? 0.6 : 1 }}>
          <div className="row" style={{ gap: 6, justifyContent: "space-between" }}>
            <span className="small subtle">{KIND_LABEL[p.kind]}</span>
            {p.flagged && <Badge tone="warn" dot>See advisor</Badge>}
          </div>
          <div className="small" style={{ fontWeight: 600 }}>{p.label}</div>
          {p.detail && <div className="small muted">{p.detail}</div>}
        </li>
      ))}
    </ul>
  );
}

export default function PcView({ hw, details, drives, suggestions }: { hw: HardwareInfo; details: MachineDetails | null; drives: StorageDrive[]; suggestions: UpgradeSuggestion[] }) {
  const parts = useMemo(() => buildParts(hw, details, drives, suggestions), [hw, details, drives, suggestions]);
  const [gl] = useState(webglAvailable);
  const [mode, setMode] = useState<"3d" | "diagram">(gl ? "3d" : "diagram");
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const on = () => setDark(isDark());
    window.addEventListener(THEME_EVENT, on);
    return () => window.removeEventListener(THEME_EVENT, on);
  }, []);
  const diagram = <PcDiagram parts={parts} />;
  return (
    <Card as="section" aria-labelledby="pc-view">
      <CardHeader
        title={<span id="pc-view">This PC</span>}
        icon={<span className="stat-icon" style={{ width: 30, height: 30, borderRadius: 9 }}><Icon name="hardware" size={16} /></span>}
        actions={gl ? (
          <SegmentedControl
            label="PC view"
            value={mode}
            onChange={setMode}
            options={[{ id: "3d", label: "3D" }, { id: "diagram", label: "Parts" }]}
          />
        ) : <span className="small subtle">3D needs WebGL; showing the parts list</span>}
      />
      {mode === "3d" && gl ? (
        <Fallback fallback={diagram}>
          <Suspense fallback={<Skeleton height={380} style={{ borderRadius: 12 }} />}>
            <PcView3D parts={parts} dark={dark} />
          </Suspense>
        </Fallback>
      ) : diagram}
    </Card>
  );
}
