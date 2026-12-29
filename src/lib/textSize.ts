// Text size: how large the whole window is drawn, as in a browser (webview zoom), so spacing and
// controls grow with the words. Picked in Settings or with Ctrl and +, - or 0, and kept for this
// PC in localStorage: it belongs to the screen, not to the settings file people copy between PCs.
import { useSyncExternalStore } from "react";
import { api } from "./api";

export const TEXT_SIZES = [90, 100, 110, 125, 150, 175] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
const DEFAULT: TextSize = 100;

const KEY = "anvil.textSize";
let size: TextSize = DEFAULT;
const listeners = new Set<() => void>();

/** A saved value that is not one of the sizes means the default. */
export function parseTextSize(v: unknown): TextSize {
  return TEXT_SIZES.find((s) => s === Number(v)) ?? DEFAULT;
}

/** The size after one step up or down, stopping at the ends. Pure. */
export function stepTextSize(from: TextSize, by: 1 | -1): TextSize {
  const i = TEXT_SIZES.indexOf(from) + by;
  return TEXT_SIZES[Math.max(0, Math.min(TEXT_SIZES.length - 1, i))];
}

export const getTextSize = () => size;

function paint(next: TextSize) {
  size = next;
  listeners.forEach((l) => l());
  void Promise.resolve().then(() => api.windowZoom(next / 100)).catch(() => {});
}

export function setTextSize(next: TextSize) {
  if (next === size) return;
  try {
    localStorage.setItem(KEY, String(next));
  } catch {
    // Storage can be off; the size still applies until Anvil closes.
  }
  paint(next);
}

/** Draw the saved size at start-up. */
export function initTextSize() {
  let saved: TextSize = DEFAULT;
  try {
    saved = parseTextSize(localStorage.getItem(KEY));
  } catch {
    // Storage can be off.
  }
  if (saved !== size) paint(saved);
}

/** What a key press does to the size, or null: Ctrl (Cmd on a Mac) with +, - or 0. Pure. */
export function textSizeKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">, from: TextSize): TextSize | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.key === "+" || e.key === "=") return stepTextSize(from, 1);
  if (e.key === "-" || e.key === "_") return stepTextSize(from, -1);
  return e.key === "0" ? DEFAULT : null;
}

/** Ctrl with the wheel moves one size per notch; a trackpad pinch sends many small ones. */
const WHEEL_GAP_MS = 180;

/** Listen for the keys and the wheel. Returns the way to stop. */
export function watchTextSize(target: Window = window): () => void {
  let last = 0;
  const key = (e: KeyboardEvent) => {
    const next = textSizeKey(e, size);
    if (next === null) return;
    e.preventDefault();
    setTextSize(next);
  };
  const wheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    if (e.deltaY === 0 || e.timeStamp - last < WHEEL_GAP_MS) return;
    last = e.timeStamp;
    setTextSize(stepTextSize(size, e.deltaY < 0 ? 1 : -1));
  };
  target.addEventListener("keydown", key);
  target.addEventListener("wheel", wheel, { passive: false });
  return () => {
    target.removeEventListener("keydown", key);
    target.removeEventListener("wheel", wheel);
  };
}

export function useTextSize(): TextSize {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, getTextSize);
}
