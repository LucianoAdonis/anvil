import { useEffect, useState } from "react";
import { uxApi, type ArgsPreview, type Profile } from "../../lib/api";
import { errorText } from "../../lib/format";
import { HelpTip } from "../help/HelpTip";
import { Badge, Button, Field, Menu, Notice } from "../ui";
import "./advanced.css";
import { t } from "../../lib/i18n";

/** Mirrors `loader_env_var` in anvil-core profiles.rs: variables that make a process load other
 *  code. A profile sets them only when it allows it. */
export function loaderEnvVar(name: string): boolean {
  const n = name.trim().toUpperCase();
  return n === "PATH" || n === "BASH_ENV" || n === "ENV" || n.endsWith("_PRELOAD")
    || ["LD_", "DYLD_", "PYTHON", "PERL5", "PERLLIB", "RUBY", "NODE_"].some((p) => n.startsWith(p));
}

export interface KvRow {
  key: string;
  value: string;
  // Extra flags can be literal strings, automatic scalars or existing structured values.
  mode?: "text" | "saved";
  saved?: unknown;
}

/** The command line with its environment in front, for a shell: `K=v line` (bash, zsh, fish 3)
 * or, for PowerShell, `$env:K="v"; line`. A copied line without the environment would run on the
 * wrong GPU for a profile that sets CUDA_VISIBLE_DEVICES. */
export function shellLine(env: [string, string][], line: string, shell: "posix" | "powershell"): string {
  if (!env.length) return line;
  if (shell === "powershell") {
    return `${env.map(([k, v]) => `$env:${k}="${v.replace(/[`"$]/g, (c) => `\`${c}`)}"`).join("; ")}; ${line}`;
  }
  const q = (v: string) => (/^[\w@%+=:,./-]*$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`);
  return `${env.map(([k, v]) => `${k}=${q(v)}`).join(" ")} ${line}`;
}

const ON_WINDOWS = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);

/** Automatic values use booleans and numbers where possible. Avoid silently rounding large IDs. */
export function parseExtraValue(v: string): unknown {
  const item = v.trim();
  if (item === "true") return true;
  if (item === "false") return false;
  if (item !== "" && /^-?\d+(\.\d+)?$/.test(item)) {
    const n = Number(item);
    if (Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n))) return n;
  }
  return v;
}

export function rowsFrom(obj: Record<string, unknown> | undefined): KvRow[] {
  return Object.entries(obj ?? {}).map(([key, original]): KvRow => {
    if (typeof original === "string") return { key, value: original, mode: "text" };
    const value = JSON.stringify(original);
    return parseExtraValue(value) === original ? { key, value } : { key, value, mode: "saved", saved: original };
  });
}

// Check the editable rows before converting to maps. Object.fromEntries silently discards
// duplicates and the Rust validator would only see the last occurrence.
export function rowProblems(rows: KvRow[], kind: "Extra flags" | "Environment variables") {
  const seen = new Map<string, number>();
  const problems: string[] = [];
  rows.forEach((row, index) => {
    const key = row.key.trim();
    if (!key) {
      if (row.value) problems.push(t("{kind} row {index} needs a name. Fill it in or remove the row.", { kind, index: index + 1 }));
      return;
    }
    const flag = kind === "Extra flags";
    const name = flag ? (key.startsWith("-") ? key : `--${key}`) : (ON_WINDOWS ? key.toUpperCase() : key);
    const first = seen.get(name);
    if (first) {
      const help = flag ? t("Use Raw arguments to repeat a flag.") : t("Choose a unique name or remove one row.");
      problems.push(t("{kind} rows {first} and {index} have the same name. {help}", { kind, first, index: index + 1, help }));
    } else seen.set(name, index + 1);
  });
  return problems;
}

export function withRows(profile: Profile, extraRows: KvRow[], envRows: KvRow[]): Profile {
  const extra = extraRows.filter((r) => r.key.trim()).map((r) => {
    const value = r.mode === "saved" ? r.saved : r.mode === "text" ? r.value : parseExtraValue(r.value);
    return [r.key.trim(), value] as const;
  });
  return {
    ...profile,
    extra: Object.fromEntries(extra),
    env: Object.fromEntries(envRows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value])),
  };
}

interface CommandResult {
  preview?: ArgsPreview;
  error?: string;
}

export function useCommandPreview(profile: Profile | null, argsText: string | null): CommandResult {
  const [result, setResult] = useState<(CommandResult & { key: string }) | null>(null);
  const key = profile ? JSON.stringify([profile, argsText]) : null;
  useEffect(() => {
    if (!key || !profile) {
      setResult(null);
      return;
    }
    let alive = true;
    const item = window.setTimeout(() => {
      uxApi.commandPreview(profile, argsText)
        .then((preview) => { if (alive) setResult({ key, preview }); })
        .catch((e) => { if (alive) setResult({ key, error: errorText(e) }); });
    }, 150);
    return () => { alive = false; window.clearTimeout(item); };
    // The key tracks all profile fields without making a new request on unrelated UI changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return result && result.key === key ? result : {};
}

/** Join arguments back into one editable line, quoting the ones with spaces or quotes. */
export function joinArgs(args: string[] | undefined): string {
  return (args ?? []).map((arg) => {
    // Match split_args in anvil-core, including a trailing slash before a separator.
    if (/^[A-Za-z0-9\-_./:=,+@%\\]+$/.test(arg) && !arg.endsWith("\\") && !arg.includes("\\\\")) return arg;
    let quoted = '"';
    for (let i = 0; i < arg.length; i++) {
      const ch = arg[i];
      if (ch === '"' || (ch === "\\" && (i + 1 === arg.length || arg[i + 1] === '"' || arg[i + 1] === "\\"))) quoted += "\\";
      quoted += ch;
    }
    return quoted + '"';
  }).join(" ");
}

function KvEditor({ label, rows, onChange, keyPlaceholder, valuePlaceholder }: {
  label: string;
  rows: KvRow[];
  onChange: (rows: KvRow[]) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
}) {
  const format = label === "Extra flags";
  const set = (i: number, patch: Partial<KvRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="kv-rows" role="group" aria-label={label}>
      {rows.map((r, i) => (
        <div className={format ? "kv-row profile-typed-flag" : "kv-row"} key={i}>
          <input aria-label={t("{label} {i} name", { label, i: i + 1 })} value={r.key} placeholder={keyPlaceholder} onChange={(e) => set(i, { key: e.target.value })} />
          <input aria-label={t("{label} {i} value", { label, i: i + 1 })} value={r.value} readOnly={r.mode === "saved"} placeholder={valuePlaceholder} onChange={(e) => set(i, { value: e.target.value })} />
          {format && (
            <select aria-label={t("{label} {i} format", { label, i: i + 1 })} value={r.mode ?? "auto"}
              onChange={(e) => {
                const mode = e.target.value;
                if (mode === "saved") set(i, { mode, value: JSON.stringify(r.saved) });
                else set(i, { mode: mode === "text" ? "text" : undefined });
              }}>
              <option value="auto">{t("Auto")}</option>
              <option value="text">{t("Text")}</option>
              {r.saved !== undefined && <option value="saved">{t("Original")}</option>}
            </select>
          )}
          <Button size="sm" variant="ghost" icon="x" aria-label={t("Remove {label} {i}", { label: label.toLowerCase(), i: i + 1 })} onClick={() => onChange(rows.filter((_, j) => j !== i))} />
        </div>
      ))}
      <div>
        <Button size="sm" icon="plus" onClick={() => onChange([...rows, { key: "", value: "" }])}>{t("Add {label}", { label: label.toLowerCase().replace(/s$/, "") })}</Button>
      </div>
    </div>
  );
}

/**
 * Every option a profile can carry beyond the basic fields: `[extra]` flags, raw arguments,
 * environment variables, and a live preview of the exact command Anvil would run.
 */
export function AdvancedEditor({ profile, argsText, onArgsText, extraRows, onExtraRows, envRows, onEnvRows, command, blocked }: {
  profile: Profile;
  command: CommandResult;
  blocked: boolean;
  argsText: string;
  onArgsText: (item: string) => void;
  extraRows: KvRow[];
  onExtraRows: (r: KvRow[]) => void;
  envRows: KvRow[];
  onEnvRows: (r: KvRow[]) => void;
}) {
  const { preview, error } = command;
  const [copiedCommand, setCopiedCommand] = useState<CommandResult | null>(null);
  const copied = !!preview && copiedCommand === command;
  const copyable = !!preview && !preview.parse_error && !preview.command.errors.length && !!preview.command.line;
  const envPrefix = preview?.command.env.map(([k, v]) => `${k}=${v}`) ?? [];

  async function copy(shell: "posix" | "powershell" = ON_WINDOWS ? "powershell" : "posix") {
    if (!preview || !copyable) return;
    try {
      await navigator.clipboard.writeText(shellLine(preview.command.env, preview.command.line, shell));
      setCopiedCommand(command);
    } catch {
      // Clipboard can be unavailable; the line stays selectable.
    }
  }

  return (
    <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="fieldset-title">{t("Advanced")}</legend>

      <Field label={t("Raw arguments")} help={<HelpTip term="raw-args" />} hint={t("Added last, exactly as written. Quote values with spaces. Ollama and Strata ignore them; use environment variables there.")}>
        <textarea
          className="args-box"
          rows={2}
          value={argsText}
          spellCheck={false}
          placeholder={t("--alias \"my model\" --top-k 40")}
          onChange={(e) => onArgsText(e.target.value)}
        />
      </Field>

      <div className="field">
        <span>{t("Extra flags")}{" "}<HelpTip title={t("Extra flags")}>{t("One flag per row, saved in the profile's [extra] table. A name without a leading dash gets --. Value true adds the flag alone; false leaves it out.")}</HelpTip></span>
        {extraRows.length > 0 && <span className="field-hint">{t("Auto recognizes numbers, true and false. Choose Text to preserve a literal value such as 001. Original keeps a structured value unchanged.")}</span>}
        <KvEditor label={t("Extra flags")} rows={extraRows} onChange={onExtraRows} keyPlaceholder="--top-k" valuePlaceholder="20" />
      </div>

      <div className="field">
        <span>{t("Environment variables")}{" "}<HelpTip title={t("Environment variables")}>{t("Set for the engine process Anvil starts, for example CUDA_VISIBLE_DEVICES=0 to pick a GPU or OLLAMA_NUM_PARALLEL=4. Names use letters, digits and _.")}</HelpTip></span>
        <KvEditor label={t("Environment variables")} rows={envRows} onChange={onEnvRows} keyPlaceholder="CUDA_VISIBLE_DEVICES" valuePlaceholder="0" />
      </div>

      <div className="field">
        <div className="advanced-head">
          <span>{t("Command preview")}</span>
          {preview?.command.vision && <Badge tone="accent" title={t("Vision projector: {vision}", { vision: preview.command.vision })}>{t("vision on")}</Badge>}
          <span className="spacer" />
          <Button size="sm" variant="ghost" icon={copied ? "check" : "copy"} onClick={() => void copy()} disabled={!copyable} title={envPrefix.length ? ON_WINDOWS ? t("Copies the environment too, for PowerShell") : t("Copies the environment too, for a POSIX shell") : undefined}>{copied ? t("Copied") : t("Copy")}</Button>
          {envPrefix.length > 0 && copyable && (
            <Menu
              label={t("Copy for another shell")}
              items={[
                { label: t("Copy for bash, zsh or fish"), onSelect: () => void copy("posix") },
                { label: t("Copy for PowerShell"), onSelect: () => void copy("powershell") },
              ]}
            />
          )}
        </div>
        <pre className="cmd-preview" aria-label={t("Command preview")} aria-live="polite">
          {blocked || error || preview?.parse_error ? t("Fix advanced options to preview this command.") : preview ? (
            <>
              {envPrefix.map((e) => <span className="env" key={e}>{e}{"\n"}</span>)}
              {preview.command.line || t("(this engine is not started by Anvil)")}
            </>
          ) : t("Building the preview...")}
        </pre>
        <span className="field-hint">{t("What Anvil runs when you press Start. Nothing runs from this page until then.")}</span>
        {preview?.command.load_note && <span className="field-hint">{preview.command.load_note}</span>}
        {preview?.command.checked_against ? (
          <span className="field-hint">{t("Flags checked against {checked_against}.", { checked_against: preview.command.checked_against })}</span>
        ) : profile.engine === "llamacpp" && preview && (argsText.trim() !== "" || extraRows.some((r) => r.key.trim())) ? (
          <span className="field-hint">{t("No installed llama-server build was read yet, so flags were checked against current llama.cpp spellings only.")}</span>
        ) : null}
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {preview?.parse_error && <Notice tone="error">{t("Raw arguments: {parse_error}.", { parse_error: preview.parse_error })}</Notice>}
      {preview && preview.command.errors.length > 0 && (
        <Notice tone="error">
          <ul>{preview.command.errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </Notice>
      )}
      {preview && preview.command.warnings.length > 0 && (
        <Notice tone="warn">
          <ul>{preview.command.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </Notice>
      )}
    </fieldset>
  );
}
