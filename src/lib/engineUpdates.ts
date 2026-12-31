// Which installed engines are behind their latest release: one answer shared by the Engines and
// Dashboard pages and the mark on the Engines menu item. The Rust side asks GitHub at most once
// an hour, unless the user presses "Check for updates".
import { automaticUpdatesAllowed } from "./updateSettings";
import { useSyncExternalStore } from "react";
import { api, type EngineKind, type UpdateCheck } from "./api";
import { errorText } from "./format";

/** The first automatic check waits, so it does not compete with start-up. */
export const FIRST_CHECK_MS = 15_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Engines whose Update button Anvil can carry out itself; the others link to their release. */
export const UPDATABLE: EngineKind[] = ["llamacpp", "koboldcpp", "llamafile", "llamaswap", "strata", "mlxlm"];

/** Engines Anvil keeps several versions of (the Versions dialog). */
export const VERSIONED: EngineKind[] = ["llamacpp", "koboldcpp", "llamafile", "llamaswap", "strata"];

export interface EngineUpdatesState {
  /** `null` until the first answer. */
  checks: UpdateCheck[] | null;
  error: string | null;
  checking: boolean;
}

const EMPTY: EngineUpdatesState = { checks: null, error: null, checking: false };
let state = EMPTY;
const listeners = new Set<() => void>();
/** The newest check wins: one that started before an install must not overwrite the one after. */
let seq = 0;

function set(patch: Partial<EngineUpdatesState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

/** Check every engine. `force` asks GitHub again even when the last answer is recent. */
export async function checkEngineUpdates(force = false): Promise<void> {
  const mine = ++seq;
  set({ checking: true, error: null });
  try {
    const checks = await api.engineUpdates(force);
    if (mine === seq) set({ checks, checking: false });
  } catch (e) {
    if (mine === seq) set({ error: errorText(e), checking: false });
  }
}

export function useEngineUpdates(): EngineUpdatesState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

/** Page visits respect the same choice as the background timer. */
export function checkEngineUpdatesOnOpen() {
  let alive = true;
  void automaticUpdatesAllowed().then((allowed) => {
    if (allowed && alive) void checkEngineUpdates();
  });
  return () => { alive = false; };
}

/** Behind the latest release, and not by the user's own choice. */
export function isOutdated(c: UpdateCheck): boolean {
  return c.state === "update_available" && !c.held;
}

export function outdated(checks: UpdateCheck[] | null): UpdateCheck[] {
  return (checks ?? []).filter(isOutdated);
}

/** Check soon after start-up and every 6 hours, while Settings allows automatic checks (read
 *  each time, so turning it off applies at once). Returns a stop function. */
export function startEngineUpdateChecks(): () => void {
  let alive = true;
  const tick = async () => {
    if (await automaticUpdatesAllowed() && alive) await checkEngineUpdates();
  };
  const first = setTimeout(tick, FIRST_CHECK_MS);
  const every = setInterval(tick, CHECK_INTERVAL_MS);
  return () => {
    alive = false;
    clearTimeout(first);
    clearInterval(every);
  };
}

/** Tests only: start empty. */
export function resetEngineUpdates() {
  seq++;
  state = EMPTY;
}
(globalThis as { __anvilResetEngineUpdates?: () => void }).__anvilResetEngineUpdates = resetEngineUpdates;
