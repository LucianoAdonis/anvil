import { t } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { glossaryEntry } from "../../lib/glossary";
import { Button, Drawer } from "../ui";
import { GlossaryEntryView } from "./GlossaryEntryView";

/**
 * One glossary entry in a side panel, opened from a HelpTip or the command palette. Related
 * terms open in place. A ? inside a dialog can open it, so it sits above dialogs
 * (.glossary-layer) and Escape closes only the panel, not the dialog under it.
 */
export function GlossaryDrawer({ id, onClose, onOpenPage }: { id: string; onClose: () => void; onOpenPage: (id: string) => void }) {
  const [current, setCurrent] = useState(id);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // Window capture runs before the dialogs' own document listeners.
      e.stopPropagation();
      closeRef.current();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const entry = glossaryEntry(current);
  if (!entry) return null;
  return (
    <div className="glossary-layer">
      <Drawer
        title={t("Glossary")}
        subtitle={entry.term}
        onClose={onClose}
        width={440}
        actions={<Button size="sm" variant="ghost" icon="external" onClick={() => onOpenPage(current)}>{t("All terms")}</Button>}
      >
        <GlossaryEntryView entry={entry} onOpen={setCurrent} headingLevel={2} />
      </Drawer>
    </div>
  );
}
