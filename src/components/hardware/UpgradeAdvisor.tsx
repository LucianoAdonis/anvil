// The upgrade advisor on the Hardware page (issue #19): each rule that applies, with what Anvil
// saw, what to do, the expected effect, and the measurement or reference behind it.
import type { Evidence, HardwareAdvice, UpgradeSuggestion } from "../../lib/api";
import { Badge, Card, CardHeader, Icon, Notice, Skeleton, TableWrap, type IconName, type Tone } from "../ui";
import { ForNewcomers, useExperience } from "../../lib/experience";

const EVIDENCE: Record<Evidence, { label: string; tone: Tone; title: string }> = {
  measured: { label: "Measured", tone: "ok", title: "Measured on the Anvil author's RTX 5090 PC, not on this PC; the source gives the date" },
  estimate: { label: "Estimate", tone: "accent", title: "Computed from your hardware and model sizes" },
  rule_of_thumb: { label: "Rule of thumb", tone: "warn", title: "Common practice, not measured on the author's PC" },
  engine_default: { label: "Engine default", tone: "neutral", title: "The engine's own default" },
};

/** Memory sizes in binary GB, as modules are sold (a 32 GB stick, not 34.4 GB). */
const gib = (b: number) => `${Math.round(b / 1024 ** 3)} GB`;
const modelGb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;

const LEVEL: Record<UpgradeSuggestion["level"], { label: string; tone: Tone }> = {
  warn: { label: "Worth fixing", tone: "warn" },
  info: { label: "Good to know", tone: "accent" },
  good: { label: "All good", tone: "ok" },
};

const PART_ICON: Record<UpgradeSuggestion["part"], IconName> = { gpu: "hardware", memory: "memory", power: "zap", driver: "refresh" };

function SuggestionCard({ s }: { s: UpgradeSuggestion }) {
  // Experts get the evidence unfolded: data over advice.
  const { isExpert } = useExperience();
  const ev = EVIDENCE[s.evidence];
  return (
    <li className={`advice-item advice-${s.level}`} aria-label={s.title}>
      <div className="row" style={{ gap: 8, alignItems: "flex-start" }}>
        <span className="stat-icon" style={{ width: 28, height: 28, borderRadius: 8, flex: "none" }}><Icon name={PART_ICON[s.part]} size={15} /></span>
        <div className="stack" style={{ gap: 6, flex: 1, minWidth: 0 }}>
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <strong>{s.title}</strong>
            <Badge tone={LEVEL[s.level].tone} dot>{LEVEL[s.level].label}</Badge>
            <Badge tone={ev.tone} title={ev.title}>{ev.label}</Badge>
            <span className="small subtle">{s.confidence} confidence</span>
          </div>
          <p className="small" style={{ margin: 0 }}>{s.observed}</p>
          <p className="small" style={{ margin: 0 }}><strong>What to do:</strong> {s.action}</p>
          <p className="small muted" style={{ margin: 0 }}><strong>Expected effect:</strong> {s.effect}</p>
          <details className="small" open={isExpert}>
            <summary>Evidence{s.next_check ? " and how to confirm" : ""}</summary>
            <p className="muted" style={{ margin: "4px 0 0" }}>{s.source}</p>
            {s.next_check && <p className="muted" style={{ margin: "4px 0 0" }}><strong>Confirm on this machine:</strong> {s.next_check}</p>}
          </details>
        </div>
      </div>
    </li>
  );
}

/** Memory modules as a compact table, so the advice can be checked against what was read. */
function MemoryTable({ advice }: { advice: HardwareAdvice }) {
  const d = advice.details;
  if (d.memory.length === 0) return null;
  const free = d.memory_slots != null ? Math.max(0, d.memory_slots - d.memory.length) : null;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="small muted">
        {d.board ? `${d.board}. ` : ""}
        {d.soldered_memory
          ? "Memory is soldered to the board."
          : `${d.memory.length} module${d.memory.length === 1 ? "" : "s"}${free != null ? `, ${free} free slot${free === 1 ? "" : "s"}` : ""}${d.memory_max_bytes ? `, up to ${gib(d.memory_max_bytes)} supported` : ""}.`}
      </div>
      <TableWrap>
      <table className="small" aria-label="Memory modules">
        <thead>
          <tr><th>Slot</th><th>Size</th><th>Type</th><th>Running at</th><th>Rated</th><th>Part</th></tr>
        </thead>
        <tbody>
          {d.memory.map((m, i) => (
            <tr key={`${m.slot}-${i}`}>
              <td>{m.slot}</td>
              <td className="num">{gib(m.size_bytes)}</td>
              <td>{m.kind ?? "n/a"}</td>
              <td className="num">{m.configured_mts ? `${m.configured_mts} MT/s` : "n/a"}</td>
              <td className="num">
                {m.rated_mts ? `${m.rated_mts} MT/s` : "n/a"}
                {m.profile_mts && m.profile_mts !== m.rated_mts ? ` (XMP/EXPO ${m.profile_mts})` : ""}
              </td>
              <td className="mono">{m.part ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </TableWrap>
    </div>
  );
}

export default function UpgradeAdvisor({ advice, error, loading }: { advice: HardwareAdvice | null; error: string | null; loading: boolean }) {
  return (
    <Card as="section" aria-labelledby="upgrade-advisor">
      <CardHeader
        title={<span id="upgrade-advisor">Upgrade advisor</span>}
        icon={<span className="stat-icon" style={{ width: 30, height: 30, borderRadius: 9 }}><Icon name="zap" size={16} /></span>}
        actions={advice?.largest_model ? <span className="small subtle">Checked against {advice.largest_model[0]} ({modelGb(advice.largest_model[1])}), your largest model</span> : undefined}
      />
      <ForNewcomers>
        <p className="small muted" style={{ marginTop: 0, marginBottom: 12 }}>
          Explicit rules, each with its evidence. Drive placement advice is under Storage below; a faster drive only shortens load times.
        </p>
      </ForNewcomers>
      {loading && !advice && <Skeleton height={90} style={{ borderRadius: 12 }} />}
      {error && <Notice tone="error">Could not read memory and power details: {error}</Notice>}
      {advice && (
        <div className="stack">
          <ul className="advice-list" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 12 }}>
            {advice.suggestions.map((s) => <SuggestionCard key={s.rule} s={s} />)}
          </ul>
          <MemoryTable advice={advice} />
        </div>
      )}
    </Card>
  );
}
