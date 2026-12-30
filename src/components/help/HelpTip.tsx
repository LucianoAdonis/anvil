import { t } from "../../lib/i18n";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useExperience } from "../../lib/experience";
import { glossaryEntry } from "../../lib/glossary";
import { useHelp } from "./HelpContext";

/**
 * A small "?" next to a setting. It opens a short plain-language note and, when the note comes
 * from the glossary, a link to the full entry. Escape or a click elsewhere closes it.
 * Safe inside a <label>: the trigger is a span with role button (a real <button> is labelable and
 * would take the label away from the input), and clicks never reach the label's control.
 * Experts never see it (the glossary stays in the command palette and on its page); `always`
 * keeps a note that holds data rather than an explanation, such as where an estimate comes from.
 */
export function HelpTip({ term, title, always = false, children }: { term?: string; title?: string; always?: boolean; children?: ReactNode }) {
  const entry = term ? glossaryEntry(term) : undefined;
  const heading = title ?? entry?.term ?? t("Help");
  const body = children ?? entry?.short;
  const [open, setOpen] = useState(false);
  const [alignEnd, setAlignEnd] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLSpanElement>(null);
  const id = useId();
  const help = useHelp();
  const { showHelpTips } = useExperience();

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  function toggle(e: React.MouseEvent | React.KeyboardEvent) {
    // Inside a <label>, keep the click from reaching the control.
    e.preventDefault();
    e.stopPropagation();
    const rect = button.current?.getBoundingClientRect();
    setAlignEnd(!!rect && typeof window !== "undefined" && rect.left > window.innerWidth - 320);
    setOpen((o) => !o);
  }

  function more(e: React.MouseEvent | React.KeyboardEvent) {
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
    if (entry) help.openGlossary?.(entry.id);
  }

  if (!body || (!showHelpTips && !always)) return null;
  return (
    <span className="helptip" ref={wrap}>
      <span
        ref={button}
        role="button"
        tabIndex={0}
        className="helptip-button"
        aria-label={t("What is {heading}?", { heading })}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") toggle(e);
        }}
      >
        ?
      </span>
      {open && (
        <span id={id} role="note" className={`helptip-pop${alignEnd ? " end" : ""}`} onClick={(e) => e.preventDefault()}>
          <strong className="helptip-title">{heading}</strong>
          <span className="helptip-body">{body}</span>
          {entry && help.openGlossary && (
            <span
              role="button"
              tabIndex={0}
              className="helptip-more"
              onClick={more}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") more(e);
              }}
            >
              {t("Read more in the glossary")}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
