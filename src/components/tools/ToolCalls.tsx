// Tool calls of one reply, as the tool loop reports them (LoopEvent): the tool, its arguments,
// whether it ran on its own or was approved, and the result. Calls waiting for the user get
// Allow and Deny buttons. Nothing is hidden: every call is listed, also the automatic ones.
//
// Used by the Chat page inline in the thread, and by the Tools page's tryout. To adopt it
// elsewhere: keep the LoopEvent list of a run (toolsApi.onEvent), pass it as `events`, and pass
// onDecide only while the run is live (it calls toolsApi.agentApprove).
import { memo } from "react";
import type { LoopEvent, ToolCallView, ToolNetwork, ToolRisk } from "../../lib/api";
import { Badge, Button, Icon, type Tone } from "../ui";
import { msg, t } from "../../lib/i18n";

export type CallStatus = "waiting" | "running" | "done" | "failed" | "denied";

export interface CallState {
  call: ToolCallView;
  status: CallStatus;
  /** Ran without asking (read-only local tool, or allowed by the user). */
  automatic: boolean;
  result: string | null;
  seconds: number | null;
}

/** Fold a run's events into one entry per tool call, in order. */
export function foldCalls(events: LoopEvent[]): CallState[] {
  const out: CallState[] = [];
  const by = new Map<string, CallState>();
  for (const e of events) {
    if (e.type === "call") {
      const s: CallState = { call: e.call, status: e.call.needs_approval ? "waiting" : "running", automatic: !e.call.needs_approval, result: null, seconds: null };
      by.set(e.call.id, s);
      out.push(s);
    } else if (e.type === "decision") {
      const s = by.get(e.id);
      if (s) {
        s.status = e.approved ? "running" : "denied";
        s.automatic = e.automatic;
      }
    } else if (e.type === "result") {
      const s = by.get(e.id);
      if (s) {
        if (s.status !== "denied") s.status = e.ok ? "done" : "failed";
        s.result = e.text;
        s.seconds = e.seconds;
      }
    }
  }
  return out;
}

const RISK_LABEL: Record<ToolRisk, string> = { read: msg("reads"), write: msg("can write"), execute: msg("runs code"), browse: msg("browses") };
const NET_LABEL: Record<ToolNetwork, string> = { local: msg("stays on this PC"), internet: msg("reaches the internet"), cloud: msg("sends data to a service") };

function riskTone(r: ToolRisk): Tone {
  return r === "read" ? "neutral" : r === "write" ? "warn" : "bad";
}

const STATUS: Record<CallStatus, { label: string; tone: Tone }> = {
  waiting: { label: msg("Waiting for you"), tone: "accent" },
  running: { label: msg("Running"), tone: "neutral" },
  done: { label: msg("Done"), tone: "ok" },
  failed: { label: msg("Failed"), tone: "bad" },
  denied: { label: msg("Denied"), tone: "warn" },
};

function pretty(v: unknown): string {
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

const PREVIEW = 600;

export const ToolCalls = memo(function ToolCalls({ events, onDecide, live = false }: {
  events: LoopEvent[];
  /** Answer a waiting call. Leave out once the run is over: waiting calls then show as unanswered. */
  onDecide?: (callId: string, allow: boolean) => void;
  /** The run is still going (shows a spinner on running calls). */
  live?: boolean;
}) {
  const calls = foldCalls(events);
  if (calls.length === 0) return null;
  return (
    <ol className="tool-calls" aria-label={t("Tool calls")}>
      {calls.map((c) => {
        const st = c.status === "waiting" && !onDecide ? { label: t("Not answered"), tone: "neutral" as Tone } : STATUS[c.status];
        const long = (c.result?.length ?? 0) > PREVIEW;
        return (
          <li key={c.call.id} className={`tool-call ${c.status}`} aria-label={t("Tool call {tool}", { tool: c.call.tool })}>
            <div className="tool-call-head">
              <Icon name={c.status === "running" && live ? "refresh" : "terminal"} size={14} className={c.status === "running" && live ? "spin" : undefined} />
              <code className="mono">{c.call.server}.{c.call.tool}</code>
              <Badge tone={riskTone(c.call.risk)} title={t(NET_LABEL[c.call.network])}>{t(RISK_LABEL[c.call.risk])}</Badge>
              {c.call.network !== "local" && <Badge tone="warn">{t(c.call.network)}</Badge>}
              <span className="spacer" />
              <Badge tone={st.tone} dot>{c.automatic && c.status !== "waiting" ? t("{label} (automatic)", { label: t(st.label) }) : t(st.label)}</Badge>
            </div>
            <details className="tool-call-args" open={c.status === "waiting"}>
              <summary>{t("Arguments")}</summary>
              <pre className="console">{pretty(c.call.arguments)}</pre>
            </details>
            {c.status === "waiting" && onDecide && (
              <div className="tool-call-ask" role="group" aria-label={t("Approve {tool}", { tool: c.call.tool })}>
                <span className="small">
                  {t("{tool} {risk_label} and {net_label}. Run it?", { tool: c.call.tool, risk_label: t(RISK_LABEL[c.call.risk]), net_label: t(NET_LABEL[c.call.network]) })}
                </span>
                <span className="spacer" />
                <Button size="sm" variant="ghost" icon="x" onClick={() => onDecide(c.call.id, false)}>{t("Deny")}</Button>
                <Button size="sm" variant="primary" icon="check" onClick={() => onDecide(c.call.id, true)}>{t("Allow")}</Button>
              </div>
            )}
            {c.result !== null && (
              long ? (
                <details className="tool-call-result">
                  <summary>{c.seconds != null ? t("Result, {seconds} s ({n} characters)", { seconds: c.seconds.toFixed(1), n: c.result.length.toLocaleString() }) : t("Result ({n} characters)", { n: c.result.length.toLocaleString() })}</summary>
                  <pre className="console">{c.result}</pre>
                </details>
              ) : (
                <div className="tool-call-result">
                  <span className="small muted">{c.seconds != null && c.seconds > 0 ? t("Result, {seconds} s", { seconds: c.seconds.toFixed(1) }) : t("Result")}</span>
                  <pre className="console">{c.result}</pre>
                </div>
              )
            )}
          </li>
        );
      })}
    </ol>
  );
});
