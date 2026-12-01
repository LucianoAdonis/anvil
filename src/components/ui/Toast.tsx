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
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" role="region" aria-label="Notifications" aria-live="polite">
        {items.map((t) => (
          <ToastView key={t.id} toast={t} onClose={() => dismiss(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastView({ toast, onClose }: { toast: ToastItem; onClose: () => void }) {
  const { tone = "info", duration = 6000 } = toast;
  useEffect(() => {
    if (!duration) return;
    const id = setTimeout(onClose, duration);
    return () => clearTimeout(id);
  }, [duration, onClose]);
  const icon = tone === "ok" ? "check" : tone === "bad" || tone === "warn" ? "alert" : "info";
  return (
    <div className={`toast ${tone}`} role={tone === "bad" ? "alert" : "status"}>
      <Icon name={icon} size={17} />
      <div className="toast-body">
        <div className="toast-title">{toast.title}</div>
        {toast.text && <div className="toast-text">{toast.text}</div>}
      </div>
      {toast.action && (
        <Button size="sm" onClick={() => { toast.action!.onClick(); onClose(); }}>{toast.action.label}</Button>
      )}
      <Button variant="ghost" size="sm" icon="x" aria-label="Dismiss notification" onClick={onClose} />
    </div>
  );
}
