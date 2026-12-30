import { useState } from "react";
import { api, autoValue, uxApi, type CommandImport, type Profile, type TextImport } from "../../lib/api";
import { errorText } from "../../lib/format";
import { baseName } from "../../lib/prompts";
import { Button, Modal, Notice } from "../ui";
import { TextArea } from "../ui/Field";
import { shortContext } from "./Defaults";
import { t } from "../../lib/i18n";

/** `base`, or the first free `base-2`, `base-3`... Names that differ only in case are the same file. */
export function freeName(base: string, names: string[], from = 1) {
  const taken = new Set(names.map((n) => n.toLowerCase()));
  let n = from;
  const name = () => (n === 1 ? base : `${base}-${n}`);
  while (taken.has(name().toLowerCase())) n++;
  return name();
}

function slots(p: Profile) {
  const n = autoValue(p.parallel);
  return n == null ? null : n === 1 ? t("1 slot") : t("{n} slots", { n });
}

interface Props {
  /** Names of the saved profiles. */
  taken: string[];
  onClose: () => void;
  /** One command: open it in the editor, unsaved. */
  onRead: (read: CommandImport) => void;
  /** Models of a llama-swap configuration were saved under these names. */
  onSaved: (names: string[]) => void;
}

/** Paste a llama-server command, or a whole llama-swap configuration. Rust reads both. */
export function CommandImportDialog({ taken, onClose, onRead, onSaved }: Props) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<TextImport | null>(null);

  async function read() {
    setBusy(true);
    setError(null);
    try {
      const got = await uxApi.profilesFromText(text);
      if (got.config) setConfig(got);
      else onRead(got.found[0]);
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  }

  async function open(file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      setText(await file.text());
    } catch (e) {
      setError(errorText(e));
    }
  }

  if (config) return <ConfigModels config={config} taken={taken} onBack={() => setConfig(null)} onClose={onClose} onSaved={onSaved} />;

  return (
    <Modal
      title={t("Profile from a command")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" type="submit" form="command-import" disabled={!text.trim()} loading={busy}>{t("Read")}</Button>
        </>
      }
    >
      <form id="command-import" className="stack" style={{ gap: 12 }} onSubmit={(ev) => { ev.preventDefault(); if (text.trim() && !busy) void read(); }}>
        <TextArea
          label={t("llama-server command or llama-swap config.yaml")}
          hint={t("You see the result before anything is saved. Nothing is run.")}
          rows={7}
          data-autofocus
          spellCheck={false}
          style={{ fontFamily: "var(--mono)" }}
          placeholder={t("llama-server -m ~/models/model.gguf \\\n  -c 32768 -np 2 -ngl 99")}
          value={text}
          onChange={(ev) => { setText(ev.target.value); setError(null); }}
        />
        <label className="btn file-button" style={{ alignSelf: "flex-start" }}>
          {t("Open a config file")}
          <input type="file" accept=".yaml,.yml,.txt,.sh,.bat,.ps1" onChange={(ev) => void open(ev.target.files?.[0])} />
        </label>
        {error && <Notice tone="error">{error}</Notice>}
      </form>
    </Modal>
  );
}

/** The models of a llama-swap configuration, to pick the ones to save as profiles. */
function ConfigModels({ config, taken, onBack, onClose, onSaved }: { config: TextImport; taken: string[]; onBack: () => void; onClose: () => void; onSaved: (names: string[]) => void }) {
  const exists = (name: string) => taken.some((item) => item.toLowerCase() === name.toLowerCase());
  // A name that is already here was probably imported before.
  const [picked, setPicked] = useState(() => new Set(config.found.flatMap((m, i) => (m.problems.length || exists(m.profile.name) ? [] : [i]))));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Every row gets its own name, whichever rows are picked.
  const names: string[] = [];
  for (const m of config.found) names.push(freeName(m.profile.name, [...taken, ...names]));

  function toggle(i: number) {
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(i)) next.add(i);
      return next;
    });
  }

  async function save() {
    setBusy(true);
    const saved: string[] = [];
    try {
      for (const [i, m] of config.found.entries()) {
        if (!picked.has(i)) continue;
        await api.profileSave({ ...m.profile, name: names[i] });
        saved.push(names[i]);
      }
      onSaved(saved);
      onClose();
    } catch (e) {
      // What was saved now has a taken name, so another Save must not make copies of it.
      if (saved.length) {
        onSaved(saved);
        setPicked((now) => new Set([...now].filter((i) => !saved.includes(names[i]))));
      }
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t("Profiles from llama-swap")}
      width={640}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onBack} disabled={busy}>{t("Back")}</Button>
          <Button variant="primary" disabled={!picked.size} loading={busy} onClick={() => void save()}>
            {picked.size === 1 ? t("Save 1 profile") : t("Save {n} profiles", { n: picked.size })}
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        {config.found.length === 0 && <p>{t("No model here runs llama-server.")}</p>}
        <ul className="swap-models">
          {config.found.map((m, i) => (
            <li key={i}>
              <label>
                <input type="checkbox" checked={picked.has(i)} disabled={m.problems.length > 0} onChange={() => toggle(i)} />
                <span>
                  <strong>{names[i]}</strong>
                  <span className="small muted">
                    {[baseName(m.profile.model), `${shortContext(m.profile.context)} context`, slots(m.profile)].filter(Boolean).join(" · ")}
                  </span>
                  {names[i] !== m.profile.name && <span className="small">{t("You already have {name}, so this one is saved as {name2}.", { name: m.profile.name, name2: names[i] })}</span>}
                  {m.problems.length > 0 && <span className="small bad-text">{t("Cannot be saved: {problems}", { problems: m.problems.join("; ") })}</span>}
                  {m.notes.map((n) => <span key={n} className="small">{n}</span>)}
                </span>
              </label>
            </li>
          ))}
        </ul>
        {config.notes.map((n) => <p key={n} className="small muted">{n}</p>)}
      </div>
    </Modal>
  );
}
