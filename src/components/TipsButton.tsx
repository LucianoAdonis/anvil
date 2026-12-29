import { t } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { useExperience } from "../lib/experience";
import { useTips } from "../lib/tips";
import { Icon } from "./ui";

/** The lightbulb in the status bar: tips on this page and every dismissed tip, with Restore.
 * Hidden at the expert level. */
export default function TipsButton() {
  const tips = useTips();
  const { isExpert } = useExperience();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // Focus goes into the popover, and Escape brings it back to the button.
    pop.current?.focus();
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  if (!tips || isExpert) return null;
  const hidden = tips.dismissed.length;
  const here = tips.current;
  const elsewhere = tips.dismissed.filter((d) => !here.some((c) => c.id === d.id));

  return (
    <span className="tips-anchor" ref={ref}>
      <button
        ref={trigger}
        type="button"
        className="tips-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={hidden ? t("Tips: {hidden} dismissed", { hidden }) : t("Tips")}
        title={t("Tips and dismissed advice")}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="lightbulb" size={14} />
        {hidden > 0 && <span className="num">{hidden}</span>}
      </button>
      {open && (
        <div className="tips-pop" role="dialog" aria-label={t("Tips")} ref={pop} tabIndex={-1}>
          <div className="tips-pop-head">
            <strong>{t("Tips")}</strong>
            {hidden > 0 && <button type="button" className="link-button small" onClick={() => tips.restore(null)}>{t("Restore all")}</button>}
          </div>
          {here.length === 0 && elsewhere.length === 0 && <p className="small muted">{t("No tips on this page, and none dismissed.")}</p>}
          {here.length > 0 && (
            <>
              <div className="list-label">{t("On this page")}</div>
              <ul>
                {here.map((tip) => {
                  const off = tips.isDismissed(tip.id);
                  return (
                    <li key={tip.id}>
                      <span className={off ? "muted" : undefined}>{tip.title}</span>
                      {off ? (
                        <button type="button" className="link-button small" onClick={() => tips.restore(tip.id)}>{t("Show")}</button>
                      ) : (
                        <button type="button" className="link-button small" onClick={() => tips.dismiss(tip.id, tip.title)}>{t("Hide")}</button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {elsewhere.length > 0 && (
            <>
              <div className="list-label">{t("Dismissed on other pages")}</div>
              <ul>
                {elsewhere.map((tip) => (
                  <li key={tip.id}>
                    <span className="muted">{tip.title || tip.id}</span>
                    <button type="button" className="link-button small" onClick={() => tips.restore(tip.id)}>{t("Restore")}</button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </span>
  );
}
