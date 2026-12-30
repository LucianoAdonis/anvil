import { useState } from "react";
import { api, optimizeApi, type ResponseCase, type ResponseRecipe } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Modal, Notice, TextArea } from "../ui";
import { t } from "../../lib/i18n";

type Props = {
  mode: "cases" | "rules";
  onClose: () => void;
  applyRecipe: (value: ResponseRecipe) => void;
  applyCases: (value: ResponseCase[]) => void;
};

/** Parse into a separate draft. Only an explicit second action can replace active inputs. */
export function ResponseImport({ mode, onClose, applyRecipe, applyCases }: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [parsed, setParsed] = useState<ResponseRecipe | ResponseCase[] | null>(null);
  const cases = mode === "cases";
  const label = cases ? t("Reply cases as JSON Lines") : t("Check recipe as JSON");
  const max = cases ? 4 * 1024 * 1024 : 128 * 1024;
  const update = (value: string) => { setText(value); setParsed(null); setError(""); };

  async function read(file: File) {
    setBusy(true);
    update("");
    try {
      if (file.size > max) setError(t("This file is too large for the selected import."));
      else setText(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
    } catch { setError(t("Could not read the selected file. Use UTF-8 text.")); }
    finally { setBusy(false); }
  }

  async function check() {
    setBusy(true);
    setError("");
    try {
      setParsed(cases ? await optimizeApi.parseCases(text) : await optimizeApi.parseRecipe(text));
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  function apply() {
    if (parsed) {
      if (Array.isArray(parsed)) applyCases(parsed);
      else applyRecipe(parsed);
      onClose();
    }
  }

  return <Modal title={cases ? t("Import reply cases") : t("Import check recipe")} width={690} onClose={onClose}
    footer={<>
      <Button onClick={onClose}>{t("Cancel")}</Button>
      {parsed ? <Button variant="primary" onClick={apply}>{cases ? t("Replace cases") : t("Replace rules")}</Button> :
        <Button variant="primary" disabled={!text.trim() || busy} onClick={() => void check()}>{t("Validate import")}</Button>}
    </>}>
    <div className="stack">
      {cases ? <>
        <p>{t("One JSON object per line, up to 40 cases and 4 MiB. Supply at least one reply per case. Omit missing replies or use null. Use an empty string for a blank reply.")}</p>
        <code className="small">{'{"baseline":"no","candidate":"yes","expected":"yes"}'}</code>
      </> : <p>{t("Load the JSON from a version 1 recipe. This changes the checks for all cases and leaves the replies intact.")}</p>}
      <label>
        {t("Choose a local file")}
        <input type="file" accept={cases ? ".jsonl,.txt" : ".json,.txt"} disabled={busy}
          onChange={(e) => { const file = e.target.files?.[0]; if (file) void read(file); e.target.value = ""; }} />
      </label>
      <TextArea label={label} rows={7} className="mono" value={text} disabled={busy} spellCheck={false} autoComplete="off"
        onChange={(e) => update(e.target.value)} />
      {parsed && <Notice tone="warn">
        {Array.isArray(parsed) ? t("{n} cases ready to replace the current replies and expected answers. Review the text before replacing anything.", { n: parsed.length }) : t("{n} rules ready to replace the current checks. Review the text before replacing anything.", { n: parsed.rules.length })}
      </Notice>}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  </Modal>;
}

export function ResponseExport({ recipe, markdown, onClose }: { recipe?: ResponseRecipe; markdown?: string; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const text = recipe ? JSON.stringify(recipe, null, 2) : markdown ?? "";
  async function write(save: boolean) {
    setBusy(true);
    setError("");
    setResult("");
    try {
      if (save) {
        const name = recipe ? "anvil-check-recipe.json" : "anvil-response-summary.md";
        const path = await api.exportSave(name, new Blob([text], { type: recipe ? "application/json" : "text/markdown" }));
        setResult(t("Saved to {path}", { path }));
      } else {
        await navigator.clipboard.writeText(text);
        setResult(t("Copied the preview."));
      }
    } catch { setError(t("Could not write the preview. Select the text above to copy it manually.")); }
    finally { setBusy(false); }
  }
  return <Modal title={recipe ? t("Review recipe") : t("Review counts only")} width={710} onClose={onClose}
    footer={<>
      <Button onClick={onClose}>{t("Close")}</Button>
      <Button disabled={busy} icon="copy" onClick={() => void write(false)}>{t("Copy preview")}</Button>
      <Button disabled={busy} icon="download" onClick={() => void write(true)}>{recipe ? t("Save JSON") : t("Save Markdown")}</Button>
    </>}>
    <div className="stack">
      {recipe ? <Notice tone="warn">{t("Includes rule text and JSON field names. Check these for private details. Leaves out cases, replies and expected answers.")}</Notice> :
        <p>{t("All cases, including those hidden by filters. Includes counts and standard rule names only. No replies, rule text, or JSON field names.")}</p>}
      <TextArea label={recipe ? t("Recipe preview") : t("Counts preview")} value={text} readOnly rows={12} className="mono" spellCheck={false} />
      {result && <p role="status">{result}</p>}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  </Modal>;
}
