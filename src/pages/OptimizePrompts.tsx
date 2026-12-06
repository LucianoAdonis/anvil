import { useEffect, useMemo, useState } from "react";
import { api, buildsApi, optimizeApi, storageApi, type PromptLibrary } from "../lib/api";
import { errorText } from "../lib/format";
import {
  FIELDS,
  TEMPLATES,
  defaultValues,
  fieldOptions,
  profileToml,
  renderPrompt,
  type FieldId,
  type FieldOption,
  type FieldValues,
  type LiveData,
} from "../lib/prompts";
import { Badge, Button, Card, CardHeader, Icon, Notice, Section, TextArea, TextInput, Toggle, useToast } from "../components/ui";

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={done ? "check" : "copy"}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
        } catch {
          setDone(false);
        }
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied" : label}
    </Button>
  );
}

const ADD = "__add__";

const GROUP_LABEL: Record<string, string> = { detected: "From this machine", library: "Library files", custom: "Yours", "built-in": "Suggestions" };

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
          <option value="">Leave out</option>
          {grouped(options).map(([g, list]) => (
            <optgroup key={g} label={GROUP_LABEL[g] ?? g}>
              {list.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </optgroup>
          ))}
          {def.custom && <option value={ADD}>Add your own...</option>}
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
          <input aria-label={`New ${def.label.toLowerCase()}`} value={text} autoFocus placeholder={`Your own ${def.label.toLowerCase()}`} onChange={(e) => setText(e.target.value)} style={{ flex: 1 }} />
          <Button size="sm" variant="primary" type="submit" disabled={!text.trim()}>Add</Button>
          <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
        </form>
      )}
      {chosen?.group === "custom" && (
        <div>
          <Button size="sm" variant="ghost" icon="trash" onClick={() => void onRemove(chosen.text)}>Remove this option</Button>
        </div>
      )}
    </div>
  );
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
      safe(optimizeApi.promptsGet(), { options: {}, saved: [] }),
      safe(api.settingsGet(), null),
      safe(buildsApi.buildView(null), null),
    ]).then(([engines, library, profiles, results, hardware, storage, prompts, settings, build]) => {
      setData({ engines, library, profiles, results: [...results].sort((a, b) => b.created_at.localeCompare(a.created_at)), hardware, storage, build });
      setLib(prompts);
      setInstallId(settings?.install_id ?? null);
      setLoaded(true);
    });
  }, []);

  const template = TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0];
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

  const markdown = useMemo(
    () => renderPrompt(template, values, options, { findings, secrets: installId ? [installId] : [] }),
    [template, values, options, findings, installId],
  );

  function chooseTemplate(id: string) {
    const t = TEMPLATES.find((x) => x.id === id) ?? TEMPLATES[0];
    setTemplateId(t.id);
    setFindings(t.findings);
    // Keep what the user chose for fields the new template shares; fill the rest.
    const fresh = defaultValues(t, options);
    setValues((v) => {
      const next: FieldValues = { ...fresh };
      for (const f of t.fields) if (touched && v[f]) next[f] = v[f];
      return next;
    });
  }

  function set(f: FieldId, v: string) {
    setTouched(true);
    setValues((old) => ({ ...old, [f]: v }));
  }

  async function addOption(f: FieldId, text: string) {
    try {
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

  async function save() {
    try {
      const saved = await optimizeApi.promptSave(name.trim() || template.title, template.id, markdown);
      setLib((l) => ({ ...l, saved: [saved, ...l.saved.filter((s) => s.id !== saved.id)] }));
      setName("");
      notify({ title: "Prompt saved", text: "Kept in prompts.json in the Anvil folder.", tone: "ok" });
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
      <Section title="Ask a bigger model" hint="Pick what you need help with; the prompt fills itself from this machine">
        <div className="grid-tiles" role="radiogroup" aria-label="Prompt templates">
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`card interactive tile-button${t.id === templateId ? " selected" : ""}`}
              role="radio"
              aria-checked={t.id === templateId}
              onClick={() => chooseTemplate(t.id)}
            >
              <strong>{t.title}</strong>
              <span className="small muted">{t.summary}</span>
            </button>
          ))}
        </div>
      </Section>

      {error && <Notice tone="error">{error}</Notice>}

      <div className="split">
        <Card aria-label="Prompt preview">
          <CardHeader
            title="Prompt"
            actions={
              <>
                <Badge tone="ok" title="User folders become ~; the install id, keys and endpoints are left out">sanitized</Badge>
                <CopyButton text={markdown} label="Copy prompt" />
              </>
            }
          />
          <pre className="console prompt-preview" aria-label="Prompt text">{markdown}</pre>
          <div className="card-foot">
            <TextInput label="Name" placeholder={template.title} value={name} onChange={(e) => setName(e.target.value)} />
            <span className="spacer" />
            <Button variant="primary" icon="download" onClick={() => void save()}>Save prompt</Button>
          </div>
        </Card>

        <Card aria-label="Prompt fields">
          <CardHeader title="Fields" />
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
              label="Add Anvil's measured findings"
              hint="Six results from the Anvil author's RTX 5090 PC, each with its date and run count"
              checked={findings}
              onChange={(e) => setFindings(e.target.checked)}
            />
          </div>
        </Card>
      </div>

      <Section title="Saved prompts" hint={lib.saved.length ? `${lib.saved.length} kept` : undefined}>
        {lib.saved.length === 0 ? (
          <div className="small muted">Saved prompts appear here, sanitized, in prompts.json in the Anvil folder.</div>
        ) : (
          <div className="stack">
            {lib.saved.map((s) => (
              <Card key={s.id}>
                <div className="row">
                  <Icon name="file" size={15} />
                  <strong>{s.name}</strong>
                  <Badge>{TEMPLATES.find((t) => t.id === s.template)?.title ?? s.template}</Badge>
                  <span className="small subtle">{s.created_at.slice(0, 10)}</span>
                  <span className="spacer" />
                  <CopyButton text={s.markdown} />
                  <Button size="sm" variant="ghost" icon="trash" aria-label={`Delete ${s.name}`} onClick={() => void remove(s.id)} />
                </div>
              </Card>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
