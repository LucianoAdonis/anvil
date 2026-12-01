// Whole-message delivery (src/lib/chatDelivery.ts): the parts of a reply that are on screen so
// far. The reply keeps arriving underneath; `null` delivery shows the reply as it is.
import { useEffect, useRef, useState } from "react";
import type { Delivery } from "../../lib/api";
import { advanceDelivery, deliveryParts, type DeliveryProgress } from "../../lib/chatDelivery";

const TICK_MS = 100;

export interface Delivered {
  /** Parts on screen, in order. */
  parts: string[];
  /** More is coming: the model is still writing, or a part waits for its delay. */
  pending: boolean;
}

/**
 * `startedAt`: when the reply began (the first part's delay counts from it). `onDone` runs once,
 * when the model finished and every part is on screen; `onReveal` after each part appears.
 */
export function useDelivery(text: string, finished: boolean, delivery: Delivery | null, startedAt: number, onDone?: () => void, onReveal?: () => void): Delivered {
  const [progress, setProgress] = useState<DeliveryProgress>(() => ({ shown: 0, lastAt: startedAt }));
  const latest = useRef({ text, finished, onDone, onReveal, progress });
  latest.current = { text, finished, onDone, onReveal, progress };
  const done = useRef(false);

  useEffect(() => {
    if (!delivery) return;
    done.current = false;
    const tick = () => {
      const cur = latest.current;
      const { parts, ready } = deliveryParts(cur.text, cur.finished, delivery.split);
      const next = advanceDelivery(cur.progress, Date.now(), parts, ready, delivery);
      if (next.shown !== cur.progress.shown) {
        latest.current.progress = next;
        setProgress(next);
        cur.onReveal?.();
      }
      // A finished reply with nothing in it (an error) has nothing to wait for.
      if (cur.finished && next.shown >= parts.length && !done.current) {
        done.current = true;
        cur.onDone?.();
      }
    };
    tick();
    const id = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(id);
  }, [delivery]);

  if (!delivery) return { parts: text ? [text] : [], pending: false };
  const { parts } = deliveryParts(text, finished, delivery.split);
  const shown = parts.slice(0, Math.min(progress.shown, parts.length));
  return { parts: shown, pending: !finished || shown.length < parts.length };
}
