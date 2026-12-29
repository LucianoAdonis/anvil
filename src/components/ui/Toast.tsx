import { t } from "../../lib/i18n";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "./Button";
import { Icon } from "./Icon";

export type ToastTone = "info" | "ok" | "warn" | "bad";

export interface ToastInput {
  title: string;
  text?: string;
  tone?: ToastTone;
  /** Milliseconds before it hides itself; 0 keeps it until closed. */
  duration?: number;
  /** One button in the toast, such as Undo. Pressing it closes the toast. */
  action?: { label: string; onClick: () => void };
}

interface ToastItem extends ToastInput {
  id: number;
}

type Notify = (t: ToastInput) => void;

// Without a provider (page tests render pages alone) notifications are a no-op.
const ToastContext = createContext<Notify>(() => {});

export function useToast(): Notify {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);

  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);
  const notify = useCallback<Notify>((t) => {
    const id = next.current++;
    setItems((list) => [...list.slice(-3), { ...t, id }]);
  }, []);

  const value = useMemo(() => notify, [notify]);
  const region = useRef<HTMLDivElement>(null);
  // F6 jumps to the newest toast's button (Undo, Run it), so a keyboard user reaches it in time.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "F6" || !items.length) return;
      const buttons = region.current?.querySelectorAll<HTMLElement>(".toast:last-child button");
      if (!buttons?.length) return;
      e.preventDefault();
      buttons[0].focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items.length]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" role="region" aria-label={t("Notifications (F6)")} aria-live="polite" ref={region}>
        {items.map((t) => (
          <ToastView key={t.id} toast={t} onClose={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** A toast with a button stays at least this long (WCAG 2.2.1: time to reach it by keyboard). */
export const ACTION_TOAST_MS = 20000;

function ToastView({ toast, onClose: dismiss }: { toast: ToastItem; onClose: (id: number) => void }) {
  const { tone = "info" } = toast;
  const duration = toast.action && toast.duration !== 0 ? Math.max(toast.duration ?? 0, ACTION_TOAST_MS) : (toast.duration ?? 6000);
  const id = toast.id;
  const onClose = useCallback(() => dismiss(id), [dismiss, id]);
  // The timer pauses while the toast is hovered or holds focus.
  const [held, setHeld] = useState({ hover: false, focus: false });
  const paused = held.hover || held.focus;
  useEffect(() => {
    if (!duration || paused) return;
    const t = setTimeout(onClose, duration);
    return () => clearTimeout(t);
  }, [duration, onClose, paused]);
  const icon = tone === "ok" ? "check" : tone === "bad" || tone === "warn" ? "alert" : "info";
  return (
    <div
      className={`toast ${tone}`}
      role={tone === "bad" ? "alert" : "status"}
      onMouseEnter={() => setHeld((h) => ({ ...h, hover: true }))}
      onMouseLeave={() => setHeld((h) => ({ ...h, hover: false }))}
      onFocus={() => setHeld((h) => ({ ...h, focus: true }))}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHeld((h) => ({ ...h, focus: false }));
      }}
    >
      <Icon name={icon} size={17} />
      <div className="toast-body">
        <div className="toast-title">{toast.title}</div>
        {toast.text && <div className="toast-text">{toast.text}</div>}
      </div>
      {toast.action && (
        <Button size="sm" title={t("F6 jumps here")} onClick={() => { toast.action!.onClick(); onClose(); }}>{toast.action.label}</Button>
      )}
      <Button variant="ghost" size="sm" icon="x" aria-label={t("Dismiss notification")} onClick={onClose} />
    </div>
  );
}
