import { t } from "../lib/i18n";
import type { ReactNode } from "react";
import { useExperience } from "../lib/experience";
import { useTip } from "../lib/tips";
import { Icon } from "./ui";

/** An advice banner the user can dismiss. `title` names it in the tips list (status bar lightbulb),
 * where a dismissed tip can be brought back. Outside a TipsProvider it shows without a close button.
 * `generic` marks advice that is not about this machine's state (a note on where data comes
 * from, a general recommendation): experts never see it. Advice about this machine stays. */
export function Tip({ id, title, tone = "info", generic = false, children }: { id: string; title: string; tone?: "info" | "warn"; generic?: boolean; children: ReactNode }) {
  const { dismissed, dismiss } = useTip(id, title);
  const { isExpert } = useExperience();
  if (dismissed || (generic && isExpert)) return null;
  return (
    <div className={`notice tip${tone === "warn" ? " warn" : ""}`} data-tip={id}>
      <Icon name={tone === "warn" ? "alert" : "lightbulb"} size={16} />
      <div className="notice-body">{children}</div>
      {dismiss && (
        <button type="button" className="tip-close" aria-label={t("Dismiss tip: {title}", { title })} title={t("Dismiss. The lightbulb in the status bar brings it back.")} onClick={dismiss}>
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}
