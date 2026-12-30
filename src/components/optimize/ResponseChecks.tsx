import { useRef, useState } from "react";
import { optimizeApi, type ResponseCase, type ResponseRecipe, type ResponseReport, type ResponseRule, type ResponseRuleKind } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Card, CardHeader, Notice, Select, TextArea, TextInput } from "../ui";
import { checkLabels } from "./responseLabels";
import { ResponseExport, ResponseImport } from "./ResponseTransfer";
import { ResponseResults } from "./ResponseResults";
import "./responseChecks.css";
import { t } from "../../lib/i18n";

const empty: ResponseCase = { baseline: null, candidate: null, expected: null };
const initial: ResponseRecipe = { version: 1, rules: [{ kind: "object" }] };
const privateText = { spellCheck: false, autoComplete: "off", autoCorrect: "off", autoCapitalize: "off" };

function RuleFields({ rule, i, change, remove }: {
  rule: ResponseRule;
  i: number;
  change: (r: ResponseRule) => void;
  remove?: () => void;
}) {
  const pointer = rule.kind === "field" || rule.kind === "string_at";
  const literal = ["contains", "excludes", "starts_with", "string_at"].includes(rule.kind);
  return <div className="response-rule stack">
    <div className="row">
      <Select label={t("Rule {i}", { i: i + 1 })} value={rule.kind} onChange={(e) => change({ kind: e.target.value as ResponseRuleKind })}>
        {Object.entries(checkLabels).map(([kind, label]) => <option key={kind} value={kind}>{t(label)}</option>)}
      </Select>
      {remove && <Button size="sm" variant="ghost" aria-label={t("Remove rule {i}", { i: i + 1 })} icon="trash" onClick={remove} />}
    </div>
    {pointer && <TextInput label={t("JSON Pointer {i}", { i: i + 1 })} placeholder="/items/0/name" {...privateText}
      hint={t("Use / between fields and array indexes. Escape ~ as ~0 and / as ~1.")}
      value={rule.pointer ?? ""} onChange={(e) => change({ ...rule, pointer: e.target.value })} />}
    {literal && <TextArea label={t("Text for rule {i}", { i: i + 1 })} rows={2} value={rule.value ?? ""} {...privateText}
      hint={rule.kind === "string_at" ? t("Exact string without quotes. Empty matches an empty JSON string.") : t("Literal, case-sensitive. Spaces count.")}
      onChange={(e) => change({ ...rule, value: e.target.value })} />}
    {rule.kind === "max_chars" && <TextInput label={t("Maximum characters {i}", { i: i + 1 })} type="number" min={1} max={32768}
      value={rule.value ?? ""} hint={t("Counts Unicode code points, including spaces.")}
      onChange={(e) => change({ ...rule, value: e.target.value })} />}
  </div>;
}

function ReplyField({ label, text, change }: { label: string; text: string | null; change: (s: string | null) => void }) {
  return <div className="stack">
    <TextArea label={label} rows={5} value={text ?? ""} onChange={(e) => change(e.target.value || null)}
      placeholder={t("Leave missing if unavailable")} {...privateText} />
    {!text && <label className="check small">
      <input type="checkbox" checked={text === ""} onChange={(e) => change(e.target.checked ? "" : null)} />
      {t("Count {label} as blank", { label: label.toLowerCase() })}
    </label>}
  </div>;
}

/** This view has no access to prompts, model state or endpoints. Keep edits in
 * the Optimize view, clear old scores on change and ignore late replies. */
export function ResponseChecks({ active }: { active: boolean }) {
  const [recipe, setRecipe] = useState(initial);
  const [cases, setCases] = useState([empty]);
  const [index, setIndex] = useState(0);
  const [report, setReport] = useState<ResponseReport | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"run" | "recipe" | null>(null);
  const [transfer, setTransfer] = useState<"cases" | "rules" | null>(null);
  const [exporting, setExporting] = useState<ResponseRecipe | null>(null);
  const sequence = useRef(0);
  const editor = useRef<HTMLDivElement>(null);
  const current = cases[index];
  const expected = recipe.rules.some((r) => r.kind === "expected");

  if (!active) return null;
  const changed = () => {
    ++sequence.current;
    setBusy(null);
    setReport(null);
    setError("");
  };
  const changeRules = (rules: ResponseRule[]) => {
    changed();
    setRecipe({ version: 1, rules });
  };
  const changeCases = (rows: ResponseCase[], position: number) => {
    changed();
    setCases(rows);
    setIndex(position);
  };
  const edit = (patch: Partial<ResponseCase>) => changeCases(cases.map((c, i) => i === index ? { ...c, ...patch } : c), index);
  const review = (i: number) => {
    setIndex(i);
    editor.current?.focus();
    editor.current?.scrollIntoView?.({ block: "start" });
  };

  async function submit(action: "run" | "recipe") {
    const token = ++sequence.current;
    setError("");
    setBusy(action);
    try {
      if (action === "recipe") {
        const checked = await optimizeApi.parseRecipe(JSON.stringify(recipe));
        if (token === sequence.current) setExporting(checked);
      } else {
        setReport(null);
        const rows = expected ? cases : cases.map(c => ({ ...c, expected: null }));
        const result = await optimizeApi.evaluate({ recipe, cases: rows });
        if (token === sequence.current) setReport(result);
      }
    } catch (e) {
      if (token === sequence.current) setError(errorText(e));
    } finally {
      if (token === sequence.current) setBusy(null);
    }
  }

  return <div className="stack response-checks">
    <p>
      {t("Paste replies from the same task to check a prompt revision. You can also check just one reply. No model is contacted. Cases stay in memory until you clear them or leave Optimize.")}
    </p>
    <div className="response-grid">
      <Card as="section" aria-label={t("Check rules")} className="stack">
        <CardHeader level={2} title={t("Rules for every case")} />
        <p className="small muted">{t("All rules must pass. JSON checks require one object with unique keys, without Markdown fences.")}</p>
        {recipe.rules.map((rule, i) => <RuleFields key={i} i={i} rule={rule}
          change={(next) => changeRules(recipe.rules.map((r, j) => i === j ? next : r))}
          remove={recipe.rules.length > 1 ? () => changeRules(recipe.rules.filter((_, j) => i !== j)) : undefined} />)}
        <div className="row">
          <Button size="sm" icon="plus" disabled={recipe.rules.length >= 12} onClick={() => changeRules([...recipe.rules, { kind: "contains" }])}>{t("Add rule")}</Button>
          <Button size="sm" onClick={() => setTransfer("rules")}>{t("Import recipe")}</Button>
          <Button size="sm" disabled={!!busy} onClick={() => void submit("recipe")}>{t("Export recipe")}</Button>
        </div>
      </Card>
      <div className="stack" tabIndex={-1} ref={editor}>
        <Card as="section" aria-label={t("Reply cases")} className="stack">
          <CardHeader level={2} title={t("Replies to check")} actions={<Button size="sm" onClick={() => setTransfer("cases")}>{t("Import cases")}</Button>} />
          <div className="row">
            <Select label={t("Current case")} value={index} onChange={(e) => setIndex(Number(e.target.value))}>
              {cases.map((_, i) => <option key={i} value={i}>{t("Case {i} of {n}", { i: i + 1, n: cases.length })}</option>)}
            </Select>
            <Button size="sm" icon="plus" disabled={cases.length >= 40} onClick={() => changeCases([...cases, empty], cases.length)}>{t("Add case")}</Button>
            {cases.length > 1 && <Button size="sm" onClick={() => {
              if (window.confirm(t("Remove case {index} and its replies?", { index: index + 1 }))) changeCases(cases.filter((_, j) => j !== index), Math.min(index, cases.length - 2));
            }}>{t("Remove case")}</Button>}
          </div>
          {expected && <TextArea label={t("Expected answer")} rows={2} value={current.expected ?? ""} {...privateText}
            hint={t("Exact text for this case. Capitalization, spaces and line breaks count.")}
            onChange={(e) => edit({ expected: e.target.value })} />}
          <ReplyField label={t("Baseline reply")} text={current.baseline} change={(baseline) => edit({ baseline })} />
          <ReplyField label={t("Candidate reply")} text={current.candidate} change={(candidate) => edit({ candidate })} />
          <p className="small muted">{t("Each reply can use up to 32,768 characters. Missing replies are excluded. Supplied blank replies fail every check.")}</p>
          <div className="row">
            <Button variant="primary" loading={busy === "run"} disabled={!!busy} onClick={() => void submit("run")}>{t("Check responses")}</Button>
            <Button variant="ghost" onClick={() => {
              if (window.confirm(t("Clear all reply cases and expected answers? This keeps your rules."))) changeCases([empty], 0);
            }}>{t("Clear replies")}</Button>
          </div>
          {error && <Notice tone="error">{error}</Notice>}
        </Card>
      </div>
    </div>
    {report && <ResponseResults report={report} recipe={recipe} review={review} />}
    {transfer && <ResponseImport mode={transfer} onClose={() => setTransfer(null)}
      applyRecipe={(r) => changeRules(r.rules)} applyCases={(rows) => changeCases(rows, 0)} />}
    {exporting && <ResponseExport recipe={exporting} onClose={() => setExporting(null)} />}
  </div>;
}
