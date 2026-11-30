import { useState } from "react";
import { glossaryEntry } from "../../lib/glossary";
import { Button, Drawer } from "../ui";
import { GlossaryEntryView } from "./GlossaryEntryView";

/** One glossary entry in a side panel, opened from a HelpTip. Related terms open in place. */
export function GlossaryDrawer({ id, onClose, onOpenPage }: { id: string; onClose: () => void; onOpenPage: (id: string) => void }) {
  const [current, setCurrent] = useState(id);
  const entry = glossaryEntry(current);
  if (!entry) return null;
  return (
    <Drawer
      title="Glossary"
      subtitle={entry.term}
      onClose={onClose}
      width={440}
      actions={<Button size="sm" variant="ghost" icon="external" onClick={() => onOpenPage(current)}>All terms</Button>}
    >
      <GlossaryEntryView entry={entry} onOpen={setCurrent} headingLevel={2} />
    </Drawer>
  );
}
