// The upgrade advisor on the Hardware page (issue #19): each rule that applies, with what Anvil
// saw, what to do, the expected effect, and the measurement or reference behind it.
import { fromData, FromData } from "../../lib/fromData";
import type { HardwareAdvice, UpgradeSuggestion } from "../../lib/api";
import { Badge, Card, CardHeader, EvidenceTag, Icon, Notice, Skeleton, TableWrap, type IconName, type Tone } from "../ui";
import { ForNewcomers, useExperience } from "../../lib/experience";
import { msg, t } from "../../lib/i18n";

/** Memory sizes in binary GB, as modules are sold (a 32 GB stick, not 34.4 GB). */
const gib = (b: number) => `${Math.round(b / 1024 ** 3)} GB`;
const modelGb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;

// Advice levels are one shape (outlined tags); the one that asks for action is the accent tag.
const LEVEL: Record<UpgradeSuggestion["level"], { label: string; tone: Tone }> = {
  warn: { label: msg("Worth fixing"), tone: "accent" },
  info: { label: msg("Good to know"), tone: "neutral" },
  good: { label: msg("All good"), tone: "neutral" },
};

const PART_ICON: Record<UpgradeSuggestion["part"], IconName> = { gpu: "hardware", memory: "memory", power: "zap", driver: "refresh" };

function SuggestionCard({ s }: { s: UpgradeSuggestion }) {
  // Experts get the evidence unfolded: data over advice.
  const { isExpert } = useExperience();
  return (
    <li className={`advice-item advice-${s.level}`} aria-label={fromData(s.title)}>
      <div className="row" style={{ gap: 8, alignItems: "flex-start" }}>
        <span className="stat-icon"><Icon name={PART_ICON[s.part]} size={15} /></span>
        <div className="stack" style={{ gap: 6, flex: 1, minWidth: 0 }}>
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <strong><FromData text={s.title} /></strong>
            <Badge tone={LEVEL[s.level].tone}>{t(LEVEL[s.level].label)}</Badge>
            <EvidenceTag evidence={s.evidence} />
            <span className="small subtle">{t("{confidence} confidence", { confidence: t(s.confidence) })}</span>
          </div>
          <p className="small" style={{ margin: 0 }}><FromData text={s.observed} /></p>
          <p className="small" style={{ margin: 0 }}><strong>{t("What to do:")}</strong> <FromData text={s.action} /></p>
          <p className="small muted" style={{ margin: 0 }}><strong>{t("Expected effect:")}</strong> <FromData text={s.effect} /></p>
          <details className="small" open={isExpert}>
            <summary>{s.next_check ? t("Evidence and how to confirm") : t("Evidence")}</summary>
            <p className="muted" style={{ margin: "4px 0 0" }}><FromData text={s.source} /></p>
            {s.next_check && <p className="muted" style={{ margin: "4px 0 0" }}><strong>{t("Confirm on this machine:")}</strong> <FromData text={s.next_check} /></p>}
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
        {[d.board, d.soldered_memory ? t("Memory is soldered to the board") : [
          d.memory.length === 1 ? t("1 memory module") : t("{n} memory modules", { n: d.memory.length }),
          free == null ? null : free === 1 ? t("1 free slot") : t("{free} free slots", { free }),
          d.memory_max_bytes ? t("up to {size} supported", { size: gib(d.memory_max_bytes) }) : null,
        ].filter(Boolean).join(", ")].filter(Boolean).join(". ")}.
      </div>
      <TableWrap>
      <table className="small" aria-label={t("Memory modules")}>
        <thead>
          <tr><th>{t("Slot")}</th><th className="num">{t("Size")}</th><th>{t("Type")}</th><th className="num">{t("Running at")}</th><th className="num">{t("Rated")}</th><th>{t("Part")}</th></tr>
        </thead>
        <tbody>
          {d.memory.map((m, i) => (
            <tr key={`${m.slot}-${i}`}>
              <td>{m.slot}</td>
              <td className="num">{gib(m.size_bytes)}</td>
              <td>{m.kind ?? "n/a"}</td>
              <td className="num">{m.configured_mts ? t("{configured_mts} MT/s", { configured_mts: m.configured_mts }) : "n/a"}</td>
              <td className="num">
                {m.rated_mts ? m.profile_mts && m.profile_mts !== m.rated_mts ? t("{rated_mts} MT/s (XMP/EXPO {profile_mts})", { rated_mts: m.rated_mts, profile_mts: m.profile_mts }) : t("{rated_mts} MT/s", { rated_mts: m.rated_mts }) : m.profile_mts && m.profile_mts !== m.rated_mts ? t("n/a (XMP/EXPO {profile_mts})", { profile_mts: m.profile_mts }) : "n/a"}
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
        title={<span id="upgrade-advisor">{t("Upgrade advisor")}</span>}
        icon={<span className="stat-icon"><Icon name="zap" size={16} /></span>}
        actions={advice?.largest_model ? <span className="small subtle">{t("Checked against {largest_model} ({largest_model2}), your largest model", { largest_model: advice.largest_model[0], largest_model2: modelGb(advice.largest_model[1]) })}</span> : undefined}
      />
      <ForNewcomers>
        <p className="small muted" style={{ marginTop: 0, marginBottom: 12 }}>
          {t("Explicit rules, each with its evidence. Drive placement advice is under Storage below; a faster drive only shortens load times.")}
        </p>
      </ForNewcomers>
      {loading && !advice && <Skeleton height={90} />}
      {error && <Notice tone="error">{t("Could not read memory and power details: {error}", { error })}</Notice>}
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
