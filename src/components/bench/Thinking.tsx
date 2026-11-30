// How a result's thinking is shown: requested, observed, and a warning when the engine forced it.
import type { BenchResult } from "../../lib/api";
import { isForced, observedLabel } from "./logic";
import { Badge } from "../ui";

export function ThinkingCell({ r }: { r: BenchResult }) {
  const forced = isForced(r);
  return (
    <span className="thinking-cell">
      <span title="requested">{r.thinking || "default"}</span>
      {r.thinking_observed && (
        <span className="muted" title="observed in the responses"> / seen {observedLabel(r)}</span>
      )}
      {forced && (
        <>
          {" "}
          <Badge tone="bad" title="Requested off, but the model thought anyway">forced</Badge>
        </>
      )}
    </span>
  );
}

export function ForcedWarning({ r }: { r: BenchResult }) {
  if (!isForced(r)) return null;
  const o = r.thinking_observed;
  const signals = o ? Object.keys(o.signals).join(", ") : "";
  return (
    <div className="notice error" role="alert">
      <strong>Thinking forced by engine.</strong> This run asked for thinking off, but the model thought in{" "}
      {o?.thinking_requests ?? "some"} of {o?.requests ?? "its"} requests{signals ? ` (${signals})` : ""}. Its speeds include
      thinking, so it must not be compared with a real thinking-off run.
    </div>
  );
}
