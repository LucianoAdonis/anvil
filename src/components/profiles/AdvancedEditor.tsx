import { useEffect, useState } from "react";
import { uxApi, type ArgsPreview, type Profile } from "../../lib/api";
import { errorText } from "../../lib/format";
import { HelpTip } from "../help/HelpTip";
import { Badge, Button, Field, Menu, Notice } from "../ui";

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
}

/** `[extra]` values from text: true/false become booleans, numbers become numbers, the rest stays text. */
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

export function parseExtraValue(v: string): unknown {
  const t = v.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (t !== "" && /^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return v;
}

export function rowsFrom(obj: Record<string, unknown> | undefined): KvRow[] {
  return Object.entries(obj ?? {}).map(([key, value]) => ({ key, value: typeof value === "string" ? value : JSON.stringify(value) }));
}

/** Join arguments back into one editable line, quoting the ones with spaces or quotes. */
export function joinArgs(args: string[] | undefined): string {
  return (args ?? []).map((a) => (a !== "" && /^[A-Za-z0-9\-_./:=,+@%\\]+$/.test(a) ? a : `"${a.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)).join(" ");
}

function KvEditor({ label, rows, onChange, keyPlaceholder, valuePlaceholder }: {
  label: string;
  rows: KvRow[];
  onChange: (rows: KvRow[]) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
}) {
  const set = (i: number, patch: Partial<KvRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="kv-rows" role="group" aria-label={label}>
      {rows.map((r, i) => (
        <div className="kv-row" key={i}>
          <input aria-label={`${label} ${i + 1} name`} value={r.key} placeholder={keyPlaceholder} onChange={(e) => set(i, { key: e.target.value })} />
          <input aria-label={`${label} ${i + 1} value`} value={r.value} placeholder={valuePlaceholder} onChange={(e) => set(i, { value: e.target.value })} />
          <Button size="sm" variant="ghost" icon="x" aria-label={`Remove ${label.toLowerCase()} ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))} />
        </div>
      ))}
      <div>
        <Button size="sm" icon="plus" onClick={() => onChange([...rows, { key: "", value: "" }])}>Add {label.toLowerCase().replace(/s$/, "")}</Button>
      </div>
    </div>
  );
}

/**
 * Every option a profile can carry beyond the basic fields: `[extra]` flags, raw arguments,
 * environment variables, and a live preview of the exact command Anvil would run.
 */
export function AdvancedEditor({ profile, argsText, onArgsText, extraRows, onExtraRows, envRows, onEnvRows }: {
  profile: Profile;
  argsText: string;
  onArgsText: (t: string) => void;
  extraRows: KvRow[];
  onExtraRows: (r: KvRow[]) => void;
  envRows: KvRow[];
  onEnvRows: (r: KvRow[]) => void;
}) {
  const [preview, setPreview] = useState<ArgsPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Rebuild the preview shortly after each edit; Rust splits the arguments and builds the line.
  const key = JSON.stringify([profile, argsText, extraRows, envRows]);
  useEffect(() => {
    let alive = true;
    const t = window.setTimeout(() => {
      const p: Profile = {
        ...profile,
        extra: Object.fromEntries(extraRows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), parseExtraValue(r.value)])),
        env: Object.fromEntries(envRows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value])),
      };
      uxApi.commandPreview(p, argsText)
        .then((v) => { if (alive) { setPreview(v); setError(null); setCopied(false); } })
        .catch((e) => { if (alive) setError(errorText(e)); });
    }, 150);
    return () => { alive = false; window.clearTimeout(t); };
  }, [key]);

  const envPrefix = preview?.command.env.map(([k, v]) => `${k}=${v}`) ?? [];

  async function copy(shell: "posix" | "powershell" = ON_WINDOWS ? "powershell" : "posix") {
    if (!preview) return;
    try {
      await navigator.clipboard.writeText(shellLine(preview.command.env, preview.command.line, shell));
      setCopied(true);
    } catch {
      // Clipboard can be unavailable; the line stays selectable.
    }
  }

  return (
    <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="fieldset-title">Advanced</legend>

      <Field label="Raw arguments" help={<HelpTip term="raw-args" />} hint="Added last, exactly as written. Quote values with spaces. Ollama and Strata ignore them; use environment variables there.">
        <textarea
          className="args-box"
          rows={2}
          value={argsText}
          spellCheck={false}
          placeholder='--alias "my model" --top-k 40'
          onChange={(e) => onArgsText(e.target.value)}
        />
      </Field>

      <div className="field">
        <span>Extra flags <HelpTip title="Extra flags">One flag per row, saved in the profile's [extra] table. A name without a leading dash gets --. Value true adds the flag alone; false leaves it out.</HelpTip></span>
        <KvEditor label="Extra flags" rows={extraRows} onChange={onExtraRows} keyPlaceholder="--top-k" valuePlaceholder="20" />
      </div>

      <div className="field">
        <span>Environment variables <HelpTip title="Environment variables">Set for the engine process Anvil starts, for example CUDA_VISIBLE_DEVICES=0 to pick a GPU or OLLAMA_NUM_PARALLEL=4. Names use letters, digits and _.</HelpTip></span>
        <KvEditor label="Environment variables" rows={envRows} onChange={onEnvRows} keyPlaceholder="CUDA_VISIBLE_DEVICES" valuePlaceholder="0" />
      </div>

      <div className="field">
        <div className="advanced-head">
          <span>Command preview</span>
          {preview?.command.vision && <Badge tone="accent" title={`Vision projector: ${preview.command.vision}`}>vision on</Badge>}
          <span className="spacer" />
          <Button size="sm" variant="ghost" icon={copied ? "check" : "copy"} onClick={() => void copy()} disabled={!preview} title={envPrefix.length ? `Copies the environment too, for ${ON_WINDOWS ? "PowerShell" : "a POSIX shell"}` : undefined}>{copied ? "Copied" : "Copy"}</Button>
          {envPrefix.length > 0 && preview && (
            <Menu
              label="Copy for another shell"
              items={[
                { label: "Copy for bash, zsh or fish", onSelect: () => void copy("posix") },
                { label: "Copy for PowerShell", onSelect: () => void copy("powershell") },
              ]}
            />
          )}
        </div>
        <pre className="cmd-preview" aria-label="Command preview" aria-live="polite">
          {preview ? (
            <>
              {envPrefix.map((e) => <span className="env" key={e}>{e}{"\n"}</span>)}
              {preview.command.line || "(this engine is not started by Anvil)"}
            </>
          ) : "Building the preview..."}
        </pre>
        <span className="field-hint">What Anvil runs when you press Start. Nothing runs from this page until then.</span>
        {preview?.command.load_note && <span className="field-hint">{preview.command.load_note}</span>}
        {preview?.command.checked_against ? (
          <span className="field-hint">Flags checked against {preview.command.checked_against}.</span>
        ) : profile.engine === "llamacpp" && preview && (argsText.trim() !== "" || extraRows.some((r) => r.key.trim())) ? (
          <span className="field-hint">No installed llama-server build was read yet, so flags were checked against current llama.cpp spellings only.</span>
        ) : null}
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {preview?.parse_error && <Notice tone="error">Raw arguments: {preview.parse_error}.</Notice>}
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
