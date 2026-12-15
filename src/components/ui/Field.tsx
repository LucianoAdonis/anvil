import { Children, cloneElement, isValidElement, useId, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

// Labelled form controls. The label wraps the control, so getByLabelText and screen readers both
// find it. The control's name is the label text alone (aria-labelledby): the hint is its
// description (aria-describedby) and a `help` button (a HelpTip) sits beside the label, so
// neither becomes part of the name that is read on every focus.

type ControlProps = { id?: string; "aria-label"?: string; "aria-labelledby"?: string; "aria-describedby"?: string };

function formControl(children: ReactNode): ReactElement<ControlProps> | null {
  if (Children.count(children) !== 1 || !isValidElement(children)) return null;
  return typeof children.type === "string" && ["input", "select", "textarea"].includes(children.type)
    ? (children as ReactElement<ControlProps>)
    : null;
}

export function Field({ label, hint, help, children, className }: {
  label: ReactNode;
  hint?: ReactNode;
  /** A HelpTip or similar, shown beside the label text but kept out of the control's name. */
  help?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const uid = useId();
  const labelId = `${uid}-label`;
  const hintId = `${uid}-hint`;
  const only = formControl(children);
  let control: ReactNode = children;
  if (only) {
    const p = only.props;
    const describedBy = [p["aria-describedby"], hint ? hintId : null].filter(Boolean).join(" ") || undefined;
    control = cloneElement(only, {
      "aria-labelledby": p["aria-label"] || p["aria-labelledby"] ? p["aria-labelledby"] : labelId,
      "aria-describedby": describedBy,
    });
  }
  return (
    <label className={className}>
      {help ? (
        <span className="field-label-row"><span id={labelId}>{label}</span>{help}</span>
      ) : (
        <span id={labelId}>{label}</span>
      )}
      {control}
      {hint && <span id={hintId} className="field-hint">{hint}</span>}
    </label>
  );
}

export function Select({ label, hint, help, children, className, ...rest }: { label: ReactNode; hint?: ReactNode; help?: ReactNode; className?: string } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <Field label={label} hint={hint} help={help} className={className}>
      <select {...rest}>{children}</select>
    </Field>
  );
}

export function TextInput({ label, hint, help, className, ...rest }: { label: ReactNode; hint?: ReactNode; help?: ReactNode; className?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <Field label={label} hint={hint} help={help} className={className}>
      <input {...rest} />
    </Field>
  );
}

export function TextArea({ label, hint, help, className, ...rest }: { label: ReactNode; hint?: ReactNode; help?: ReactNode; className?: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <Field label={label} hint={hint} help={help} className={className}>
      <textarea {...rest} />
    </Field>
  );
}
