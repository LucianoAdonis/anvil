import { t } from "../../lib/i18n";
import { EXPERIENCE_CHOICES, useExperience } from "../../lib/experience";
import { Button, Icon } from "../ui";

/**
 * The experience question for installs that finished the first-run guide before levels existed.
 * It sits above the page until answered; closing it keeps "some" (what they see meanwhile), so it
 * is asked once. Settings can change the level later.
 */
export function ExperiencePrompt() {
  const x = useExperience();
  if (!x.shouldAsk) return null;
  return (
    <div className="page shell-notice">
      <section className="notice tip" aria-label={t("How much should Anvil explain?")}>
        <Icon name="sparkles" size={16} />
        <div className="notice-body stack" style={{ gap: 8 }}>
          <strong>{t("How much should Anvil explain?")}</strong>
          <div className="row">
            {EXPERIENCE_CHOICES.map((c) => (
              <Button key={c.id} size="sm" title={t(c.effect)} onClick={() => void x.setLevel(c.id)}>{t(c.label)}</Button>
            ))}
          </div>
          <span className="small muted">{t("Closing keeps \"I use LM Studio or Ollama\". Settings can change it.")}</span>
        </div>
        <button type="button" className="tip-close" aria-label={t("Close and keep I use LM Studio or Ollama")} onClick={() => void x.setLevel("some")}>
          <Icon name="x" size={14} />
        </button>
      </section>
    </div>
  );
}

/** Shown after a guide button opened a page: back to the same step, or end the guide. */
export function GuideResume({ onResume, onEnd }: { onResume: () => void; onEnd: () => void }) {
  return (
    <div className="page shell-notice">
      <section className="notice tip" aria-label={t("First-run guide paused")}>
        <Icon name="sparkles" size={16} />
        <div className="notice-body row">
          <span>{t("The first-run guide is paused here.")}</span>
          <Button size="sm" onClick={onResume}>{t("Back to the guide")}</Button>
        </div>
        <button type="button" className="tip-close" aria-label={t("End the guide")} onClick={onEnd}>
          <Icon name="x" size={14} />
        </button>
      </section>
    </div>
  );
}
