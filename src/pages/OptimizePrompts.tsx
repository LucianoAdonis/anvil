import { useEffect, useMemo, useState } from "react";
import { api, buildsApi, optimizeApi, storageApi, type PromptLibrary, type SavedPrompt } from "../lib/api";
import { errorText, date } from "../lib/format";
import {
  FIELDS,
  TEMPLATES,
  defaultValues,
  fieldOptions,
  profileToml,
  renderPrompt,
  sanitizePrompt,
  type FieldId,
  type FieldOption,
  type FieldValues,
  type LiveData,
} from "../lib/prompts";
import { Badge, Button, Card, CardHeader, Icon, Modal, Notice, Section, TextArea, TextInput, Toggle, useToast } from "../components/ui";
import { msg, t } from "../lib/i18n";

export function CopyButton({ text, label = t("Copy"), disabled }: { text: string; label?: string; disabled?: boolean }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const done = copied === text;
  return (
    <>
    <Button
      disabled={disabled}
      size="sm"
      variant="ghost"
      icon={done ? "check" : "copy"}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(text);
          setFailed(false);
        } catch {
          setCopied(null);
          setFailed(true);
        }
        setTimeout(() => setCopied(null), 1500);
      }}
    >
      {done ? t("Copied") : label}
    </Button>
    {failed && <span role="alert">{t("Clipboard unavailable. Copy the visible text manually.")}</span>}
    </>
  );
}

const ADD = "__add__";

const GROUP_LABEL: Record<string, string> = { detected: msg("From this machine"), library: msg("Library files"), custom: msg("Yours"), "built-in": msg("Suggestions") };

function grouped(options: FieldOption[]): [string, FieldOption[]][] {
  const out = new Map<string, FieldOption[]>();
  for (const o of options) out.set(o.group, [...(out.get(o.group) ?? []), o]);
  return [...out.entries()];
}

function SelectField({
  field,
  options,
  value,
  onChange,
  onAdd,
  onRemove,
}: {
  field: FieldId;
  options: FieldOption[];
  value: string | undefined;
  onChange: (v: string) => void;
  onAdd: (text: string) => Promise<void>;
  onRemove: (text: string) => Promise<void>;
}) {
  const def = FIELDS[field];
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const chosen = options.find((o) => o.id === value);
  return (
    <div className="field">
      <label>
        {def.label}
        <select
          value={value ?? ""}
          onChange={(e) => {
            if (e.target.value === ADD) setAdding(true);
            else onChange(e.target.value);
          }}
        >
          <option value="">{t("Leave out")}</option>
          {grouped(options).map(([g, list]) => (
            <optgroup key={g} label={t(GROUP_LABEL[g] ?? g)}>
              {list.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </optgroup>
          ))}
          {def.custom && <option value={ADD}>{t("Add your own...")}</option>}
        </select>
        {def.hint && <span className="field-hint">{def.hint}</span>}
      </label>
      {adding && (
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!text.trim()) return;
            await onAdd(text.trim());
            setText("");
            setAdding(false);
          }}
        >
          <input aria-label={t("New {label}", { label: def.label.toLowerCase() })} value={text} autoFocus placeholder={t("Your own {label}", { label: def.label.toLowerCase() })} onChange={(e) => setText(e.target.value)} style={{ flex: 1 }} />
          <Button size="sm" variant="primary" type="submit" disabled={!text.trim()}>{t("Add")}</Button>
          <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>{t("Cancel")}</Button>
        </form>
      )}
      {chosen?.group === "custom" && (
        <div>
          <Button size="sm" variant="ghost" icon="trash" onClick={() => void onRemove(chosen.text)}>{t("Remove this option")}</Button>
        </div>
      )}
    </div>
  );
}

function PromptRevision({ prompt, secrets, full, onClose, onSaved }: {
  prompt: SavedPrompt;
  secrets: string[];
  full: boolean;
  onClose: () => void;
  onSaved: (saved: SavedPrompt) => void;
}) {
  const [name, setName] = useState(() => sanitizePrompt(prompt.name + " (revision)", secrets));
  const [draft, setDraft] = useState(() => sanitizePrompt(prompt.markdown, secrets));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const safe = sanitizePrompt(draft, secrets);
  const save = async () => {
    if (busy || full) return;
    setBusy(true);
    try {
      const saved = await optimizeApi.promptSave(sanitizePrompt(name.trim(), secrets), prompt.template, safe);
      onSaved(saved);
      onClose();
    } catch {
      setError(t("Could not save this revision. The original is unchanged."));
      setBusy(false);
    }
  };
  return <Modal title={t("Review saved prompt")} width={740} onClose={() => { if (!busy) onClose(); }} footer={<>
    <Button disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
    <CopyButton text={safe} label={t("Copy reviewed prompt")} disabled={!safe.trim()} />
    <Button variant="primary" loading={busy} disabled={full || !name.trim() || !safe.trim()} onClick={() => void save()}>{t("Save as new prompt")}</Button>
  </>}>
    <div className="stack">
      <p>{t("Edit a copy. The filtered preview below is what will be copied or saved. Review any personal details before sharing.")}</p>
      {full && <Notice tone="warn">{t("All 100 saved slots are in use. Make room first to keep the original when saving a revision.")}</Notice>}
      <TextInput label={t("Revision name")} maxLength={120} value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
      <TextArea label={t("Edit saved prompt")} rows={7} value={draft} disabled={busy} spellCheck={false}
        onChange={(e) => setDraft(e.target.value)} />
      <pre className="console prompt-preview" aria-label={t("Reviewed prompt")}>{safe}</pre>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  </Modal>;
}

export default function PromptBuilder() {
  const notify = useToast();
  const [data, setData] = useState<LiveData>({});
  const [lib, setLib] = useState<PromptLibrary>({ options: {}, saved: [] });
  const [installId, setInstallId] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState(TEMPLATES[0].id);
  const [values, setValues] = useState<FieldValues>({});
  const [touched, setTouched] = useState(false);
  const [findings, setFindings] = useState(TEMPLATES[0].findings);
  const [name, setName] = useState("");
  const [limitSetup, setLimitSetup] = useState(false);
  const [review, setReview] = useState<SavedPrompt | null>(null);
  const [settingsMissing, setSettingsMissing] = useState(false);
  const [libraryMissing, setLibraryMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const safe = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
    Promise.all([
      safe(api.enginesDetect(), []),
      safe(api.libraryScan(), []),
      safe(api.profilesList(), []),
      safe(api.resultsList(), []),
      safe(api.hardware(), null),
      safe(storageApi.overview(), null),
      safe(optimizeApi.promptsGet(), null),
      safe(api.settingsGet(), null),
      safe(buildsApi.buildView(null), null),
    ]).then(([engines, library, profiles, results, hardware, storage, prompts, settings, build]) => {
      setData({ engines, library, profiles, results: [...results].sort((a, b) => b.created_at.localeCompare(a.created_at)), hardware, storage, build });
      if (prompts) setLib(prompts);
      setSettingsMissing(!settings);
      setLibraryMissing(!prompts);
      setInstallId(settings?.install_id ?? null);
      setLoaded(true);
    });
  }, []);

  const template = TEMPLATES.find((item) => item.id === templateId) ?? TEMPLATES[0];
  const options = useMemo(() => fieldOptions({ ...data, custom: lib.options }), [data, lib.options]);

  // Fresh defaults for each template until the user edits a field.
  useEffect(() => {
    if (!loaded || touched) return;
    setValues(defaultValues(template, options));
  }, [loaded, template, options, touched]);

  // The configuration field follows the chosen profile until it is edited by hand.
  const chosenProfile = data.profiles?.find((p) => values.settings === `profile:${p.name}`) ?? null;
  useEffect(() => {
    if (!template.fields.includes("config") || !chosenProfile) return;
    setValues((v) => (v.config && v.config !== "" && !v.config.startsWith("name = ") ? v : { ...v, config: profileToml(chosenProfile) }));
  }, [chosenProfile, template]);

  const secrets = useMemo(() => installId ? [installId] : [], [installId]);
  const markdown = useMemo(
    () => renderPrompt(template, values, options, { findings, secrets, limitSetup }),
    [template, values, options, findings, secrets, limitSetup],
  );

  function chooseTemplate(id: string) {
    const item = TEMPLATES.find((x) => x.id === id) ?? TEMPLATES[0];
    setTemplateId(item.id);
    setFindings(item.findings);
    // Keep what the user chose for fields the new template shares; fill the rest.
    const fresh = defaultValues(item, options);
    setValues((v) => {
      const next: FieldValues = { ...fresh };
      for (const f of item.fields) if (touched && v[f]) next[f] = v[f];
      return next;
    });
  }

  function set(f: FieldId, v: string) {
    setTouched(true);
    setValues((old) => ({ ...old, [f]: v }));
  }

  async function addOption(f: FieldId, text: string) {
    try {
      if (text !== sanitizePrompt(text, secrets)) {
        setError(t("Remove private paths, addresses or credentials before saving a new option."));
        return;
      }
      const next = await optimizeApi.promptOptionAdd(f, text);
      setLib(next);
      set(f, `custom:${text.split(/\s+/).join(" ")}`);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function removeOption(f: FieldId, text: string) {
    try {
      setLib(await optimizeApi.promptOptionRemove(f, text));
      set(f, "");
    } catch (e) {
      setError(errorText(e));
    }
  }

  function remember(saved: SavedPrompt) {
    setLib((l) => ({ ...l, saved: [saved, ...l.saved.filter((s) => s.id !== saved.id)].slice(0, 100) }));
    notify({ title: t("Prompt saved"), text: t("Kept in prompts.json in the Anvil folder."), tone: "ok" });
  }

  async function save() {
    try {
      const saved = await optimizeApi.promptSave(sanitizePrompt(name.trim() || template.title, secrets), template.id, markdown);
      remember(saved);
      setName("");
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function remove(id: string) {
    try {
      setLib(await optimizeApi.promptDelete(id));
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <div className="stack-lg">
      <Section title={t("Ask a bigger model")} hint={t("Pick what you need help with; the prompt fills itself from this machine")}>
        <div className="grid-tiles" role="radiogroup" aria-label={t("Prompt templates")}>
          {TEMPLATES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`card interactive tile-button${item.id === templateId ? " selected" : ""}`}
              role="radio"
              aria-checked={item.id === templateId}
              onClick={() => chooseTemplate(item.id)}
            >
              <strong>{item.title}</strong>
              <span className="small muted">{item.summary}</span>
            </button>
          ))}
        </div>
      </Section>

      {error && <Notice tone="error">{error}</Notice>}

      <div className="split">
        <Card aria-label={t("Prompt preview")}>
          <CardHeader
            title={t("Prompt")}
            actions={
              <>
                <CopyButton text={markdown} label={t("Copy prompt")} disabled={!loaded} />
              </>
            }
          />
          <Toggle label={t("Omit setup details")} checked={limitSetup} onChange={(e) => setLimitSetup(e.target.checked)}
            hint={t("Hides engine, model, profile, hardware, drives and configuration. Keeps your task, notes and selected benchmark summary.")} />
          <p className="small muted">{t("Review before sharing. Known credentials, URLs and home directory names are filtered. Free text may still identify you.")}</p>
          {settingsMissing && <Notice tone="warn">{t("Settings unavailable. Check the preview for your install ID.")}</Notice>}
          <pre className="console prompt-preview" aria-label={t("Prompt text")}>{markdown}</pre>
          <div className="card-foot">
            <TextInput label={t("Name")} placeholder={template.title} value={name} onChange={(e) => setName(e.target.value)} />
            <span className="spacer" />
            <Button variant="primary" icon="download" disabled={!loaded} onClick={() => void save()}>{t("Save prompt")}</Button>
          </div>
        </Card>

        <Card aria-label={t("Prompt fields")}>
          <CardHeader title={t("Fields")} />
          <div className="stack">
            {template.fields.map((f) =>
              FIELDS[f].kind === "select" ? (
                <SelectField
                  key={f}
                  field={f}
                  options={options[f]}
                  value={values[f]}
                  onChange={(v) => set(f, v)}
                  onAdd={(text) => addOption(f, text)}
                  onRemove={(text) => removeOption(f, text)}
                />
              ) : (
                <TextArea
                  key={f}
                  label={FIELDS[f].label}
                  hint={FIELDS[f].hint}
                  placeholder={FIELDS[f].placeholder}
                  rows={f === "config" ? 8 : 3}
                  className={f === "config" ? "mono" : undefined}
                  value={values[f] ?? ""}
                  onChange={(e) => set(f, e.target.value)}
                />
              ),
            )}
            <Toggle
              label={t("Add Anvil's measured findings")}
              hint={t("Six results from the Anvil author's RTX 5090 PC, each with its date and run count")}
              checked={findings}
              onChange={(e) => setFindings(e.target.checked)}
            />
          </div>
        </Card>
      </div>

      <Section title={t("Saved prompts")} hint={lib.saved.length ? t("{n} kept", { n: lib.saved.length }) : undefined}>
        {libraryMissing ? <Notice tone="warn">{t("Could not load the saved prompt library.")}</Notice> : lib.saved.length === 0 ? (
          <div className="small muted">{t("Saved prompts appear here, sanitized, in prompts.json in the Anvil folder.")}</div>
        ) : (
          <div className="stack">
            {lib.saved.map((s) => (
              <Card key={s.id}>
                <div className="row">
                  <Icon name="file" size={15} />
                  <strong>{sanitizePrompt(s.name, secrets)}</strong>
                  <Badge>{TEMPLATES.find((item) => item.id === s.template)?.title ?? s.template}</Badge>
                  <span className="small subtle">{date(s.created_at)}</span>
                  <span className="spacer" />
                  <Button size="sm" onClick={() => setReview(s)}>{t("Review and revise")}</Button>
                  <Button size="sm" variant="ghost" icon="trash" aria-label={t("Delete {name}", { name: s.name })} onClick={() => void remove(s.id)} />
                </div>
              </Card>
            ))}
          </div>
        )}
      </Section>
      {review && <PromptRevision full={lib.saved.length >= 100} prompt={review} secrets={secrets} onClose={() => setReview(null)} onSaved={remember} />}
    </div>
  );
}
