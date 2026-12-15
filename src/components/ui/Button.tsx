import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  /** Trailing icon, after the label. */
  iconEnd?: IconName;
  /** Shows a spinner in place of the icon and ignores presses. It stays focusable (aria-disabled,
   *  not disabled), so keyboard and screen-reader focus is not dropped to the page. */
  loading?: boolean;
  block?: boolean;
  children?: ReactNode;
}

/** The one button. An icon-only button must pass `aria-label`. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, iconEnd, loading = false, block = false, className, children, type = "button", disabled, onClick, ...rest },
  ref,
) {
  const iconOnly = children == null || children === false;
  const cls = [
    "btn",
    variant !== "secondary" && `btn-${variant}`,
    size !== "md" && `btn-${size}`,
    iconOnly && "btn-icon",
    block && "btn-block",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  const iconSize = size === "sm" ? 14 : 16;
  return (
    <button
      ref={ref}
      type={type}
      className={cls}
      disabled={disabled}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      onClick={(e) => {
        if (loading) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      {...rest}
    >
      {loading ? <Icon name="refresh" size={iconSize} className="spin" /> : icon ? <Icon name={icon} size={iconSize} /> : null}
      {iconOnly ? null : <span className="btn-label">{children}</span>}
      {iconEnd && <Icon name={iconEnd} size={iconSize} />}
    </button>
  );
});
