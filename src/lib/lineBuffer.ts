// A console that keeps the last N lines: appends are batched into one render per animation
// frame, and the text is built once per flush (an engine logging every request used to grow one
// string without end and copy it on each line).
import { useCallback, useEffect, useRef, useState } from "react";

/** Lines kept by default (about what the backend keeps in memory per run). */
export const CONSOLE_LINES = 2000;

/** Append `add` to `lines`, keeping the last `max`. Pure. */
export function appendCapped(lines: string[], add: string[], max = CONSOLE_LINES): string[] {
  if (add.length === 0) return lines;
  const all = lines.concat(add);
  return all.length > max ? all.slice(all.length - max) : all;
}

const nextFrame: (cb: () => void) => void =
  typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
    ? (cb) => { window.requestAnimationFrame(() => cb()); }
    : (cb) => { setTimeout(cb, 16); };

/**
 * `[text, push, reset]`: `text` is null until the first line (or `reset`), `push` adds a line
 * (rendered on the next frame), `reset(lines | null)` replaces everything at once.
 */
export function useLineBuffer(max = CONSOLE_LINES): [string | null, (line: string) => void, (lines: string[] | null) => void] {
  const [lines, setLines] = useState<string[] | null>(null);
  const pending = useRef<string[]>([]);
  const scheduled = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const push = useCallback((line: string) => {
    pending.current.push(line);
    if (scheduled.current) return;
    scheduled.current = true;
    nextFrame(() => {
      scheduled.current = false;
      const add = pending.current;
      pending.current = [];
      if (alive.current) setLines((prev) => appendCapped(prev ?? [], add, max));
    });
  }, [max]);

  const reset = useCallback((next: string[] | null) => {
    pending.current = [];
    setLines(next == null ? null : appendCapped([], next, max));
  }, [max]);

  const text = lines == null ? null : lines.join("\n");
  return [text, push, reset];
}
