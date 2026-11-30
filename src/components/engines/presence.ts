import { useEffect, useState } from "react";
import { engineOpsApi, type EnginePresence, type PresenceView } from "../../lib/api";
import type { Tone } from "../ui";

/** Badge tone for a presence: a loaded model is ok, an idle server is a warning (it answers but
 * cannot chat), an app with no server is neutral. */
export function presenceTone(p: EnginePresence): Tone {
  return p.tone === "ok" ? "ok" : p.tone === "idle" || p.tone === "warn" ? "warn" : "neutral";
}

/** What each engine is doing, polled. `null` until the first answer; stays `null` when the
 * command is unavailable (older backend, tests without the mock). */
export function usePresence(pollMs = 10_000, refreshKey = 0): PresenceView | null {
  const [view, setView] = useState<PresenceView | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      Promise.resolve()
        .then(() => engineOpsApi.presence())
        .then((v) => { if (!cancelled) setView(v); })
        .catch(() => {});
    };
    load();
    const id = pollMs > 0 ? setInterval(load, pollMs) : undefined;
    return () => { cancelled = true; if (id) clearInterval(id); };
  }, [pollMs, refreshKey]);
  return view;
}
