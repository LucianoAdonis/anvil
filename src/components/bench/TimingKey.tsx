import { t } from "../../lib/i18n";
import { markLabel, type Timing } from "../../lib/timing";

/**
 * The key to the timing triad (purple fastest like for like, green an engine's best, yellow slower
 * than its best). Set once per screen, beside the first table or chart that carries a mark.
 */
export function TimingKey() {
  return (
    <>
      <span className="t-key t-best">{t("Fastest like for like")}</span>
      <span className="t-key t-pb">{t("Engine's best")}</span>
      <span className="t-key t-slow">{t("Slower than its best")}</span>
    </>
  );
}

/** What a coloured figure means, for screen readers (the colour and its glyph are visual only). */
export function MarkNote({ t }: { t: Timing | undefined }) {
  const label = markLabel(t);
  return label ? <span className="sr-only">, {label}</span> : null;
}
