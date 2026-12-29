import { t, useLang } from "../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { glossary, GLOSSARY_CATEGORIES, searchGlossary, type GlossaryCategory } from "../lib/glossary";
import { INTENT_EVENT, takeIntent } from "../lib/intents";
import { useExperience } from "../lib/experience";
import { GlossaryEntryView } from "../components/help/GlossaryEntryView";
import { Card, EmptyState, PageHeader, SegmentedControl } from "../components/ui";

type Filter = "all" | GlossaryCategory;

/** Every term in plain words. Search matches other names too ("backend" finds Engine). */
export default function Glossary() {
  const lang = useLang();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [focus, setFocus] = useState<string | null>(null);
  const { showHelpTips } = useExperience();

  // The palette or a HelpTip can ask for one term: show everything and scroll to it.
  useEffect(() => {
    const apply = () => {
      const intent = takeIntent("glossary");
      if (intent?.startsWith("term:")) {
        setQuery("");
        setFilter("all");
        setFocus(intent.slice(5));
      }
    };
    apply();
    window.addEventListener(INTENT_EVENT, apply);
    return () => window.removeEventListener(INTENT_EVENT, apply);
  }, []);

  useEffect(() => {
    if (!focus) return;
    const el = document.getElementById(`term-${focus}`);
    el?.scrollIntoView?.({ block: "start" });
    el?.classList.add("flash");
    const t = window.setTimeout(() => el?.classList.remove("flash"), 1600);
    return () => window.clearTimeout(t);
  }, [focus]);

  const entries = useMemo(() => {
    const inCategory = filter === "all" ? glossary() : glossary().filter((e) => e.category === filter);
    return searchGlossary(query, inCategory);
  }, [query, filter, lang]); // eslint-disable-line react-hooks/exhaustive-deps -- glossary() follows the language

  const counts = useMemo(() => Object.fromEntries(GLOSSARY_CATEGORIES.map((c) => [c.id, glossary().filter((e) => e.category === c.id).length])), []);

  return (
    <div className="page">
      <PageHeader
        title={t("Glossary")}
        description={showHelpTips
          ? t("The words local LLM tools use, in plain language. Every ? next to a setting links here.")
          : t("The words local LLM tools use, in plain language.")}
      />
      <div className="glossary-tools">
        <label className="glossary-search">
          <span className="sr-only">{t("Search the glossary")}</span>
          <input
            type="search"
            value={query}
            placeholder={t("Search: quantization, VRAM, backend, MoE...")}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
        </label>
        <SegmentedControl<Filter>
          label={t("Category")}
          value={filter}
          onChange={setFilter}
          options={[{ id: "all", label: t("All") }, ...GLOSSARY_CATEGORIES.map((c) => ({ id: c.id, label: t(c.label), count: counts[c.id] }))]}
        />
      </div>
      {entries.length === 0 ? (
        <EmptyState icon="search" title={t("No term matches")}>{t("Try a shorter word, or another name for the same idea.")}</EmptyState>
      ) : (
        <div className="glossary-grid">
          {entries.map((e) => (
            <Card key={e.id}>
              <GlossaryEntryView entry={e} headingLevel={2} onOpen={(id) => { setQuery(""); setFilter("all"); setFocus(null); window.setTimeout(() => setFocus(id), 0); }} />
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
