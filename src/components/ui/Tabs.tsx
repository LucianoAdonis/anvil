import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export interface SegmentOption<T extends string> {
  id: T;
  label: ReactNode;
  icon?: IconName;
  count?: number;
}

/**
 * A segmented control: a group of toggle buttons (aria-pressed), one pressed at a time.
 * Used for in-page views such as Library / Downloads / Storage.
 */
export function SegmentedControl<T extends string>({ options, value, onChange, label }: {
  options: SegmentOption<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}>
          {o.icon && <Icon name={o.icon} size={15} />}
          {o.label}
          {o.count != null && o.count > 0 && <span className="count" aria-hidden="true">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}
