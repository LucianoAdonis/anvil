import { t } from "../../lib/i18n";
import { glossaryEntry, type GlossaryEntry } from "../../lib/glossary";
import { Chip } from "../ui";

/** One glossary entry: the short answer, the longer explanation, an example and related terms. */
export function GlossaryEntryView({ entry, onOpen, headingLevel = 3 }: { entry: GlossaryEntry; onOpen?: (id: string) => void; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <article className="glossary-entry" id={`term-${entry.id}`} aria-labelledby={`term-${entry.id}-h`}>
      <H id={`term-${entry.id}-h`} className="glossary-term">{entry.term}</H>
      {entry.aka && entry.aka.length > 0 && <div className="small muted">{t("Also called: {aka}", { aka: entry.aka.join(", ") })}</div>}
      <p className="glossary-short">{entry.short}</p>
      {entry.body.map((p, i) => (
        <p key={i} className="glossary-body">{p}</p>
      ))}
      {entry.example && <p className="glossary-example"><strong>{t("Example:")}</strong> {entry.example}</p>}
      {entry.related && entry.related.length > 0 && (
        <div className="chips" aria-label={t("Related terms")}>
          {entry.related.map((id) => {
            const r = glossaryEntry(id);
            if (!r) return null;
            return onOpen ? (
              <button key={id} type="button" className="chip chip-button" onClick={() => onOpen(id)}>{r.term}</button>
            ) : (
              <Chip key={id}>{r.term}</Chip>
            );
          })}
        </div>
      )}
    </article>
  );
}
