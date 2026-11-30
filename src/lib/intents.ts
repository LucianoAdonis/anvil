// One-shot requests from the command palette or the onboarding guide to a page, for example
// "open the new profile editor". The page takes its intent when it mounts; it is then gone.

const pending = new Map<string, string>();
export const INTENT_EVENT = "anvil:intent";

export function setIntent(page: string, intent: string) {
  pending.set(page, intent);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(INTENT_EVENT, { detail: { page, intent } }));
}

export function takeIntent(page: string): string | null {
  const v = pending.get(page) ?? null;
  pending.delete(page);
  return v;
}
