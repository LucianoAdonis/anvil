import { useId, type InputHTMLAttributes, type ReactNode } from "react";

/** A switch. It is a real checkbox (role switch) wrapped in its label. The hint is its
 *  description, not part of its name. */
export function Toggle({ label, hint, ...rest }: { label: ReactNode; hint?: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const uid = useId();
  const hintId = `${uid}-hint`;
  const named = rest["aria-label"] || rest["aria-labelledby"];
  return (
    <label className="toggle">
      <input
        type="checkbox"
        role="switch"
        {...rest}
        aria-labelledby={named ? rest["aria-labelledby"] : `${uid}-label`}
        aria-describedby={hint ? [rest["aria-describedby"], hintId].filter(Boolean).join(" ") : rest["aria-describedby"]}
      />
      <span className="toggle-track" aria-hidden="true" />
      <span className="toggle-text">
        <span id={`${uid}-label`}>{label}</span>
        {hint && <span id={hintId} className="field-hint">{hint}</span>}
      </span>
    </label>
  );
}
