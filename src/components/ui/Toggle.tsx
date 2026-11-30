import type { InputHTMLAttributes, ReactNode } from "react";

/** A switch. It is a real checkbox (role switch) wrapped in its label. */
export function Toggle({ label, hint, ...rest }: { label: ReactNode; hint?: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" {...rest} />
      <span className="toggle-track" aria-hidden="true" />
      <span className="toggle-text">
        <span>{label}</span>
        {hint && <span className="field-hint">{hint}</span>}
      </span>
    </label>
  );
}
