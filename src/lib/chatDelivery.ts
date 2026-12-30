// Whole-message delivery for the Chat page: the reply is written hidden behind a typing
// indicator, then shown complete after a delay, either fixed or as long as typing it would take.
// With `split`, a long reply arrives as one bubble per paragraph, each after its own delay, like
// a messaging app. Display only: the reply is requested at full speed and saved as it streams.
// Pure functions, tested in chatDelivery.test.ts; the hook is useDelivery.ts.
import type { Delivery } from "./api";
import { msg, t } from "./i18n";

/** What a chat that turns whole-message delivery on starts with. */
export const WHOLE_DEFAULTS: Delivery = {
  mode: "whole",
  delay: "typing",
  seconds: 3,
  chars_per_second: 30,
  min_seconds: 1,
  max_seconds: 12,
  split: false,
};

export const MAX_DELAY_SECONDS = 300;
export const MAX_TYPING_CPS = 1000;

/** Typing speeds offered as presets, in characters a second. */
export const TYPING_CHOICES: { cps: number; label: string }[] = [
  { cps: 12, label: msg("Slow typist") },
  { cps: 30, label: msg("Typist") },
  { cps: 80, label: msg("Fast") },
];

function num(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

/** A delivery from settings with every field in range; `null` (or a stream mode) is streaming. */
export function normalDelivery(d: Partial<Delivery> | null | undefined): Delivery | null {
  if (!d || d.mode !== "whole") return null;
  const min = num(d.min_seconds, 0, MAX_DELAY_SECONDS, WHOLE_DEFAULTS.min_seconds);
  const max = Math.max(min, num(d.max_seconds, 0, MAX_DELAY_SECONDS, WHOLE_DEFAULTS.max_seconds));
  return {
    mode: "whole",
    delay: d.delay === "fixed" ? "fixed" : "typing",
    seconds: num(d.seconds, 0, MAX_DELAY_SECONDS, WHOLE_DEFAULTS.seconds),
    chars_per_second: num(d.chars_per_second, 1, MAX_TYPING_CPS, WHOLE_DEFAULTS.chars_per_second),
    min_seconds: min,
    max_seconds: max,
    split: !!d.split,
  };
}

/** How long to wait before showing `part`, in milliseconds. */
export function partDelayMs(part: string, d: Delivery): number {
  if (d.delay === "fixed") return Math.round(d.seconds * 1000);
  const typing = part.length / Math.max(1, d.chars_per_second);
  return Math.round(Math.min(d.max_seconds, Math.max(d.min_seconds, typing)) * 1000);
}

/**
 * Paragraphs of a Markdown reply: text split at blank lines, never inside a ``` or ~~~ code
 * block (a block that is still open keeps everything after it). Empty paragraphs are dropped.
 */
export function splitParagraphs(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    const p = cur.join("\n").trim();
    if (p) out.push(p);
    cur = [];
  };
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const item = line.trim();
    const marker = item.startsWith("```") ? "```" : item.startsWith("~~~") ? "~~~" : null;
    if (fence) {
      cur.push(line);
      if (marker === fence) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      cur.push(line);
      continue;
    }
    if (item === "") flush();
    else cur.push(line);
  }
  flush();
  return out;
}

/**
 * The parts a reply is delivered in, and how many of them are complete. Without `split` the
 * whole reply is one part, complete when it finished. With `split`, every paragraph but the one
 * still being written is complete; all are when the reply finished.
 */
export function deliveryParts(text: string, finished: boolean, split: boolean): { parts: string[]; ready: number } {
  if (!split) {
    const item = text.trim() ? text : "";
    return { parts: item ? [item] : [], ready: finished && item ? 1 : 0 };
  }
  const parts = splitParagraphs(text);
  return { parts, ready: finished ? parts.length : Math.max(0, parts.length - 1) };
}

/** How far a delivery has got: parts shown, and when the last one was shown (or the reply began). */
export interface DeliveryProgress {
  shown: number;
  lastAt: number;
}

/**
 * Show every complete part whose delay has passed at `now`. The first part waits its delay
 * from the start of the reply (so a slow model is not made slower); each later part waits its
 * own delay after the one before it was shown.
 */
export function advanceDelivery(p: DeliveryProgress, now: number, parts: string[], ready: number, d: Delivery): DeliveryProgress {
  let { shown, lastAt } = p;
  while (shown < Math.min(ready, parts.length)) {
    const due = lastAt + partDelayMs(parts[shown], d);
    if (now < due) break;
    shown += 1;
    // The next delay counts from now: a part that waited for the model is not followed by a burst.
    lastAt = now;
  }
  return { shown, lastAt };
}

/** "3 s" or "typing at 30 chars/s, 1 to 12 s", for hints and preset summaries. */
export function deliveryLabel(d: Delivery | null): string {
  if (!d) return "streamed";
  const how = d.delay === "fixed" ? t("after {seconds} s", { seconds: d.seconds }) : t("typing at {chars_per_second} chars/s ({min_seconds} to {max_seconds} s)", { chars_per_second: d.chars_per_second, min_seconds: d.min_seconds, max_seconds: d.max_seconds });
  return d.split ? t("whole {how}, by paragraph", { how }) : t("whole {how}", { how });
}
