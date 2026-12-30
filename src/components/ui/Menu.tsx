import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "./Button";
import { Icon, type IconName } from "./Icon";

export interface MenuEntry {
  label: string;
  icon?: IconName;
  onSelect?: () => void;
  href?: string;
  danger?: boolean;
  disabled?: boolean;
  /** Set on every entry to make a single-choice menu: the current one gets a check mark. */
  checked?: boolean;
}

/** An overflow ("more") menu. Arrow keys move, Escape closes, a click outside closes. */
export function Menu({ label, items, icon = "more", trigger, buttonLabel, size = "sm", placement = "below", variant, className, triggerLabel }: {
  label: string;
  items: MenuEntry[];
  icon?: IconName;
  trigger?: ReactNode;
  /** Visible text on the trigger (a labelled button with a chevron instead of a bare icon). */
  buttonLabel?: string;
  size?: "sm" | "md";
  /** "above" opens upwards (for triggers at the bottom of the window, like the sidebar foot). */
  placement?: "below" | "above";
  /** Trigger style; defaults to secondary with a label, ghost without. */
  variant?: "secondary" | "ghost";
  className?: string;
  /** Accessible name for a labelled trigger, when its visible text alone is not enough. */
  triggerLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  // Where the menu actually opens: the asked placement, flipped when it would leave the window.
  const [side, setSide] = useState(placement);

  useLayoutEffect(() => {
    if (!open) {
      setSide(placement);
      return;
    }
    const el = menu.current;
    const anchor = wrap.current;
    if (!el || !anchor || typeof window.innerHeight !== "number") return;
    const r = anchor.getBoundingClientRect();
    const h = el.offsetHeight;
    if (!h) return;
    const below = window.innerHeight - r.bottom;
    const above = r.top;
    if (placement === "below" && below < h + 12 && above > below) setSide("above");
    else if (placement === "above" && above < h + 12 && below > above) setSide("below");
  }, [open, placement]);

  useEffect(() => {
    if (!open) return;
    const first =
      wrap.current?.querySelector<HTMLElement>('[aria-checked="true"]') ??
      wrap.current?.querySelector<HTMLElement>('[role^="menuitem"]');
    first?.focus();
    function onDown(e: MouseEvent) {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    }
    // Tabbing out of the menu closes it too, not only a click outside.
    function onFocusOut(e: FocusEvent) {
      const to = e.relatedTarget as Node | null;
      if (to && wrap.current && !wrap.current.contains(to)) setOpen(false);
    }
    const el = wrap.current;
    document.addEventListener("mousedown", onDown);
    el?.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("mousedown", onDown);
      el?.removeEventListener("focusout", onFocusOut);
    };
  }, [open]);

  /** Back to the trigger, so the next Tab continues from the menu instead of the top of the page. */
  function focusTrigger() {
    const opener = button.current ?? wrap.current?.querySelector<HTMLElement>("button, [tabindex]");
    opener?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      setOpen(false);
      focusTrigger();
      return;
    }
    if (!open || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const nodes = Array.from(wrap.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    const i = nodes.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home" ? 0
      : e.key === "End" ? nodes.length - 1
      : e.key === "ArrowDown" ? (i + 1) % nodes.length
      : (i - 1 + nodes.length) % nodes.length;
    nodes[next]?.focus();
  }

  function choose(item: MenuEntry) {
    setOpen(false);
    // Focus the trigger first; an action that moves focus itself (a dialog) still wins.
    focusTrigger();
    item.onSelect?.();
  }

  return (
    <div className={`menu-anchor${className ? ` ${className}` : ""}`} ref={wrap} onKeyDown={onKeyDown}>
      {trigger ?? (
        <Button
          ref={button}
          variant={variant ?? (buttonLabel ? "secondary" : "ghost")}
          size={buttonLabel ? size : "sm"}
          icon={icon}
          iconEnd={buttonLabel ? "chevronDown" : undefined}
          aria-label={buttonLabel ? triggerLabel : label}
          title={buttonLabel ? (triggerLabel ?? label) : undefined}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => setOpen((o) => !o)}
        >
          {buttonLabel}
        </Button>
      )}
      {open && (
        <div ref={menu} className={`menu${side === "above" ? " above" : ""}`} role="menu" id={menuId} aria-label={label}>
          {items.map((item) =>
            item.href ? (
              <a key={item.label} role="menuitem" className={`menu-item${item.danger ? " danger" : ""}`} href={item.href} target="_blank" rel="noreferrer" onClick={() => { setOpen(false); focusTrigger(); }}>
                {item.icon && <Icon name={item.icon} size={15} />}
                {item.label}
              </a>
            ) : (
              <button
                key={item.label}
                type="button"
                role={item.checked === undefined ? "menuitem" : "menuitemradio"}
                aria-checked={item.checked}
                className={`menu-item${item.danger ? " danger" : ""}`}
                disabled={item.disabled}
                onClick={() => choose(item)}
              >
                {item.icon && <Icon name={item.icon} size={15} />}
                {item.label}
                {item.checked && <Icon name="check" size={15} className="menu-check" />}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
