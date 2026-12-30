// How a result's thinking is shown: requested, observed, and a warning when the engine forced it.
import { t } from "../../lib/i18n";
import type { BenchResult } from "../../lib/api";
import { isForced, observedLabel } from "./logic";
import { Badge } from "../ui";

export function ThinkingCell({ r }: { r: BenchResult }) {
  const forced = isForced(r);
  return (
    <span className="thinking-cell">
      <span title={t("requested")}>{t(r.thinking || "default")}</span>
      {r.thinking_observed && (
        <span className="muted" title={t("observed in the responses")}> / {t("seen {thinking}", { thinking: t(observedLabel(r)) })}</span>
      )}
      {forced && (
        <>
          {" "}
          <Badge tone="bad" title={t("Requested off, but the model thought anyway")}>{t("forced")}</Badge>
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
      <strong>{t("Thinking forced by engine.")}</strong>{" "}
      {signals ? t("This run asked for thinking off, but the model thought in {thinking_requests} of {requests} requests ({signals}). Its speeds include thinking, so it must not be compared with a real thinking-off run.", { thinking_requests: o?.thinking_requests ?? t("some"), requests: o?.requests ?? t("its"), signals }) : t("This run asked for thinking off, but the model thought in {thinking_requests} of {requests} requests. Its speeds include thinking, so it must not be compared with a real thinking-off run.", { thinking_requests: o?.thinking_requests ?? t("some"), requests: o?.requests ?? t("its") })}
    </div>
  );
}
