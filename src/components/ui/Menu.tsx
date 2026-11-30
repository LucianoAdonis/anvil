import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "./Button";
import { Icon, type IconName } from "./Icon";

export interface MenuEntry {
  label: string;
  icon?: IconName;
  onSelect?: () => void;
  href?: string;
  danger?: boolean;
  disabled?: boolean;
}

/** An overflow ("more") menu. Arrow keys move, Escape closes, a click outside closes. */
export function Menu({ label, items, icon = "more", trigger }: { label: string; items: MenuEntry[]; icon?: IconName; trigger?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const first = wrap.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
    function onDown(e: MouseEvent) {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      setOpen(false);
      button.current?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const nodes = Array.from(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const i = nodes.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? (i + 1) % nodes.length : (i - 1 + nodes.length) % nodes.length;
    nodes[next]?.focus();
  }

  function choose(item: MenuEntry) {
    setOpen(false);
    item.onSelect?.();
  }

  return (
    <div className="menu-anchor" ref={wrap} onKeyDown={onKeyDown}>
      {trigger ?? (
        <Button
          ref={button}
          variant="ghost"
          size="sm"
          icon={icon}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => setOpen((o) => !o)}
        />
      )}
      {open && (
        <div className="menu" role="menu" id={menuId} aria-label={label}>
          {items.map((item) =>
            item.href ? (
              <a key={item.label} role="menuitem" className={`menu-item${item.danger ? " danger" : ""}`} href={item.href} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>
                {item.icon && <Icon name={item.icon} size={15} />}
                {item.label}
              </a>
            ) : (
              <button key={item.label} type="button" role="menuitem" className={`menu-item${item.danger ? " danger" : ""}`} disabled={item.disabled} onClick={() => choose(item)}>
                {item.icon && <Icon name={item.icon} size={15} />}
                {item.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
