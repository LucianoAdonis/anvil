// Reveal a reply at a reading pace (src/lib/chatPace.ts): the text grows at `tps` tokens per
// second while the full reply keeps arriving underneath. Pace 0 shows everything at once.
import { useEffect, useRef, useState } from "react";
import { nextReveal, revealText, tokensBehind } from "../../lib/chatPace";

const TICK_MS = 50;

/** Reduced motion: no typewriter, the reply shows as it arrives. */
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

export function usePacedText(text: string, pace: number, cpt: number, finished: boolean, onDone?: () => void, onTick?: () => void) {
  const tps = prefersReducedMotion() ? 0 : pace;
  const [shown, setShown] = useState(() => (tps > 0 ? 0 : text.length));
  const shownRef = useRef(shown);
  const lenRef = useRef(text.length);
  lenRef.current = text.length;
  const cb = useRef({ onDone, onTick, finished });
  cb.current = { onDone, onTick, finished };

  useEffect(() => {
    if (tps <= 0) {
      shownRef.current = lenRef.current;
      setShown(lenRef.current);
      return;
    }
    let last = Date.now();
    const id = window.setInterval(() => {
      const now = Date.now();
      const next = nextReveal(shownRef.current, lenRef.current, now - last, tps, cpt);
      last = now;
      if (next !== shownRef.current) {
        shownRef.current = next;
        setShown(next);
        cb.current.onTick?.();
      }
      if (cb.current.finished && next >= lenRef.current) cb.current.onDone?.();
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [tps, cpt]);

  if (tps <= 0) return { text, revealing: false, behind: 0 };
  const visible = revealText(text, Math.min(shown, text.length));
  return { text: visible, revealing: true, behind: tokensBehind(visible.length, text.length, cpt) };
}
