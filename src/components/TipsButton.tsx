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
        aria-label={hidden ? `Tips: ${hidden} dismissed` : "Tips"}
        title="Tips and dismissed advice"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="lightbulb" size={14} />
        {hidden > 0 && <span className="num">{hidden}</span>}
      </button>
      {open && (
        <div className="tips-pop" role="dialog" aria-label="Tips" ref={pop} tabIndex={-1}>
          <div className="tips-pop-head">
            <strong>Tips</strong>
            {hidden > 0 && <button type="button" className="link-button small" onClick={() => tips.restore(null)}>Restore all</button>}
          </div>
          {here.length === 0 && elsewhere.length === 0 && <p className="small muted">No tips on this page, and none dismissed.</p>}
          {here.length > 0 && (
            <>
              <div className="list-label">On this page</div>
              <ul>
                {here.map((t) => {
                  const off = tips.isDismissed(t.id);
                  return (
                    <li key={t.id}>
                      <span className={off ? "muted" : undefined}>{t.title}</span>
                      {off ? (
                        <button type="button" className="link-button small" onClick={() => tips.restore(t.id)}>Show</button>
                      ) : (
                        <button type="button" className="link-button small" onClick={() => tips.dismiss(t.id, t.title)}>Hide</button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {elsewhere.length > 0 && (
            <>
              <div className="list-label">Dismissed on other pages</div>
              <ul>
                {elsewhere.map((t) => (
                  <li key={t.id}>
                    <span className="muted">{t.title || t.id}</span>
                    <button type="button" className="link-button small" onClick={() => tips.restore(t.id)}>Restore</button>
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
