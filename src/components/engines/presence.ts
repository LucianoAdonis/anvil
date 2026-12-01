import type { EnginePresence } from "../../lib/api";
import type { Tone } from "../ui";

/** Badge tone for a presence: a loaded model is ok, an idle server is a warning (it answers but
 * cannot chat), an app with no server is neutral. Presence itself comes from the shared engine
 * state (src/lib/engineStatus.ts), never from a page's own poll. */
export function presenceTone(p: EnginePresence): Tone {
  return p.tone === "ok" ? "ok" : p.tone === "idle" || p.tone === "warn" ? "warn" : "neutral";
}
