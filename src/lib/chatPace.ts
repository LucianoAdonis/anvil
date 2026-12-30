import { msg, t } from "./i18n";
// Reading pace for the Chat page: reveal a reply at a chosen speed in tokens per second while
// the model writes at full speed. Display only; the stored reply is always the full text.
// Pure functions, tested in chatPace.test.ts.

export interface PaceChoice {
  tps: number;
  label: string;
  hint: string;
}

export const PACE_CHOICES: PaceChoice[] = [
  { tps: 0, label: msg("Off"), hint: msg("as fast as the model") },
  { tps: 8, label: msg("Reading pace"), hint: msg("about 8 tok/s") },
  { tps: 15, label: msg("Fast reader"), hint: msg("about 15 tok/s") },
  { tps: 30, label: msg("Skim"), hint: msg("about 30 tok/s") },
];

export const MAX_PACE = 60;
/** Characters per token when the engine has not reported a count (the planning estimate). */
export const CHARS_PER_TOKEN = 4;

/** A pace from settings: anything not a positive finite number is off (0). */
export function normalPace(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(v, 200) : 0;
}

/** Characters per token of a reply, from the engine's token count when known, else 4. */
export function charsPerToken(text: string, tokens: number | null | undefined): number {
  if (!tokens || tokens <= 0 || text.length === 0) return CHARS_PER_TOKEN;
  return Math.min(8, Math.max(1.5, text.length / tokens));
}

/**
 * How many characters to show after `elapsedMs` more milliseconds: `shown` grows by
 * `tps * cpt` characters a second and never passes what has arrived. Pace 0 shows everything.
 */
export function nextReveal(shown: number, available: number, elapsedMs: number, tps: number, cpt: number = CHARS_PER_TOKEN): number {
  if (tps <= 0 || available <= 0) return available;
  const step = (Math.max(0, elapsedMs) / 1000) * tps * cpt;
  return Math.min(available, Math.max(0, shown) + step);
}

/** The first `shown` characters, never cutting a surrogate pair (an emoji) in half. */
export function revealText(text: string, shown: number): string {
  let n = Math.max(0, Math.floor(shown));
  if (n >= text.length) return text;
  const code = text.charCodeAt(n - 1);
  if (n > 0 && code >= 0xd800 && code <= 0xdbff) n -= 1;
  return text.slice(0, n);
}

/** Tokens still to show, from the characters not yet revealed. */
export function tokensBehind(shown: number, available: number, cpt: number = CHARS_PER_TOKEN): number {
  return Math.max(0, Math.round((available - shown) / cpt));
}

/** "Reading pace (8 tok/s)", "Off", or "12 tok/s" for a pace not in the list. */
export function paceLabel(tps: number): string {
  const p = normalPace(tps);
  if (p === 0) return t("Off");
  const known = PACE_CHOICES.find((c) => c.tps === p);
  return known ? `${t(known.label)} (${p} tok/s)` : `${p} tok/s`;
}
