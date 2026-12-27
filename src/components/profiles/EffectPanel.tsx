import { useEffect, useState } from "react";
import { autoValue, defaultsApi, type Profile, type ProfileEffect } from "../../lib/api";
import { useExperience } from "../../lib/experience";
import { bytes, errorText } from "../../lib/format";
import { Badge, Button, Icon, Notice } from "../ui";

function CopyLine({ text, label, disabled }: { text: string; label: string; disabled?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={done ? "check" : "copy"}
      disabled={disabled}
      aria-label={`Copy ${label}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        } catch {
          // The text stays selectable.
        }
      }}
    >
      {done ? "Copied" : "Copy"}
    </Button>
  );
}

const VERDICT: Record<string, { text: string; tone: "ok" | "warn" | "bad" }> = {
  fits_vram: { text: "fits in VRAM", tone: "ok" },
  partial_offload: { text: "spills to RAM", tone: "warn" },
  does_not_fit: { text: "does not fit", tone: "bad" },
};

/**
 * What a profile changes: the trade-off in one line, the exact launch command, the request
 * settings sent with every chat request, and the expected VRAM from the fit estimator.
 * `modelPath` is the GGUF file for the estimate (a library match); without one the estimate says so.
 */
export function EffectPanel({ profile, modelPath, showCommand = true }: { profile: Profile; modelPath: string | null; showCommand?: boolean }) {
  const { isExpert } = useExperience();
  const [result, setResult] = useState<{ key: string; effect?: ProfileEffect; error?: string } | null>(null);
  const key = JSON.stringify([profile, modelPath]);

  useEffect(() => {
    let alive = true;
    const t = window.setTimeout(() => {
      defaultsApi
        .effect(profile, modelPath)
        .then((e) => { if (alive) { setResult({ key, effect: e }); } })
        .catch((e) => { if (alive) setResult({ key, error: errorText(e) }); });
    }, 150);
    return () => { alive = false; window.clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const { error, effect } = result?.key === key ? result : {};
  if (error) return <Notice tone="error">{error}</Notice>;
  if (!effect) return <div className="effect-panel small muted">Working out what this profile changes...</div>;

  const envLines = effect.command.env.map(([k, v]) => `${k}=${v}`);
  const commandText = [...envLines, effect.command.line].filter(Boolean).join("\n");
  const request = JSON.stringify(effect.request, null, 2);
  const verdict = effect.fit ? VERDICT[effect.fit.verdict] : null;
  // Auto slots: the estimate counts the 4 llama.cpp runs (one for other engines).
  const slots = autoValue(profile.parallel);
  const counted = slots ?? (profile.engine === "llamacpp" ? 4 : 1);
  const slotText = `${counted} ${counted === 1 ? "slot" : "slots"}${slots == null ? " (Auto)" : ""}`;

  return (
    <section className="effect-panel" aria-label="What it changes">
      <div className="effect-tradeoff">
        <Icon name="info" size={15} />
        <span><strong>Trade-off.</strong> {effect.tradeoff}</span>
      </div>
      <div className="effect-grid">
        <div className="effect-block">
          <span className="fieldset-title">Expected VRAM</span>
          {effect.fit && verdict ? (
            <>
              <div className="effect-vram">
                <strong className="num">{bytes(effect.fit.total_bytes)}</strong>
                <Badge tone={verdict.tone} dot>{verdict.text}</Badge>
                <span className="small muted">
                  {bytes(effect.fit.kv_cache_bytes)} of cache for {slotText}
                  {effect.model_file ? `, ${effect.model_file}` : ""} (estimate)
                </span>
              </div>
              {!!effect.fit.notes?.length && (
                <details>
                  <summary>Memory breakdown</summary>
                  {effect.fit.notes.map((note) => <p key={note} className="small muted">{note}</p>)}
                  <p className="small muted">These estimates assume the requested cache and approximate runtime overhead. The engine may apply different settings.</p>
                </details>
              )}
            </>
          ) : effect.fit_note ? (
            <span className="small muted">{effect.fit_note}</span>
          ) : (
            <span className="small muted">Pick a model that matches a GGUF file in the library to estimate memory.</span>
          )}
        </div>
        <details open={isExpert}>
          <summary>{showCommand ? "Launch command and request settings" : "Request settings"}</summary>
          <div className="stack">
            {showCommand && (
              <div className="effect-block">
                <div className="effect-head">
                  <span className="fieldset-title">Launch command</span>
                  {effect.command.vision && <Badge tone="accent" title={`Vision projector: ${effect.command.vision}`}>vision on</Badge>}
                  <span className="spacer" />
                  <CopyLine key={commandText} text={commandText} label="launch command" disabled={!!effect.command.errors.length || !effect.command.line} />
                </div>
                <pre className="cmd-preview" aria-label="Launch command">
                  {envLines.map((e) => <span className="env" key={e}>{e}{"\n"}</span>)}
                  {effect.command.line || "(this engine is not started by Anvil)"}
                </pre>
                {effect.command.load_note && <span className="field-hint">{effect.command.load_note}</span>}
                {effect.command.checked_against && <span className="field-hint">Flags checked against {effect.command.checked_against}.</span>}
              </div>
            )}
            <div className="effect-block">
              <div className="effect-head">
                <span className="fieldset-title">Request settings</span>
                <span className="spacer" />
                <CopyLine key={request} text={request} label="request settings" />
              </div>
              <pre className="cmd-preview" aria-label="Request settings">{request === "{}" ? "{} (nothing added; the engine decides)" : request}</pre>
              <span className="field-hint">Merged into every chat request Anvil sends with this profile.</span>
            </div>
          </div>
        </details>
      </div>
      {effect.command.warnings.length > 0 && (
        <Notice tone="warn"><ul>{effect.command.warnings.map((w) => <li key={w}>{w}</li>)}</ul></Notice>
      )}
    </section>
  );
}
