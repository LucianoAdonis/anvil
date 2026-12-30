import { LANGUAGES, setLang, t, useLangChoice, type LangChoice } from "../../lib/i18n";

/** The app's language, in Settings and at the start of the first-run guide. Applies at once. */
export function LanguageSelect({ label }: { label?: string }) {
  const choice = useLangChoice();
  return (
    <select aria-label={label} value={choice} onChange={(e) => void setLang(e.target.value as LangChoice)}>
      <option value="system">{t("Same as this computer")}</option>
      {LANGUAGES.map((l) => <option key={l.id} value={l.id} lang={l.id}>{l.label}</option>)}
    </select>
  );
}
