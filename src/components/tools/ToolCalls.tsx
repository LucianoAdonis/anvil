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

const RISK_LABEL: Record<ToolRisk, string> = { read: "reads", write: "can write", execute: "runs code", browse: "browses" };
const NET_LABEL: Record<ToolNetwork, string> = { local: "stays on this PC", internet: "reaches the internet", cloud: "sends data to a service" };

function riskTone(r: ToolRisk): Tone {
  return r === "read" ? "neutral" : r === "write" ? "warn" : "bad";
}

const STATUS: Record<CallStatus, { label: string; tone: Tone }> = {
  waiting: { label: "Waiting for you", tone: "accent" },
  running: { label: "Running", tone: "neutral" },
  done: { label: "Done", tone: "ok" },
  failed: { label: "Failed", tone: "bad" },
  denied: { label: "Denied", tone: "warn" },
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
    <ol className="tool-calls" aria-label="Tool calls">
      {calls.map((c) => {
        const st = c.status === "waiting" && !onDecide ? { label: "Not answered", tone: "neutral" as Tone } : STATUS[c.status];
        const long = (c.result?.length ?? 0) > PREVIEW;
        return (
          <li key={c.call.id} className={`tool-call ${c.status}`} aria-label={`Tool call ${c.call.tool}`}>
            <div className="tool-call-head">
              <Icon name={c.status === "running" && live ? "refresh" : "terminal"} size={14} className={c.status === "running" && live ? "spin" : undefined} />
              <code className="mono">{c.call.server}.{c.call.tool}</code>
              <Badge tone={riskTone(c.call.risk)} title={NET_LABEL[c.call.network]}>{RISK_LABEL[c.call.risk]}</Badge>
              {c.call.network !== "local" && <Badge tone="warn">{c.call.network}</Badge>}
              <span className="spacer" />
              <Badge tone={st.tone} dot>{st.label}{c.automatic && c.status !== "waiting" ? " (automatic)" : ""}</Badge>
            </div>
            <details className="tool-call-args" open={c.status === "waiting"}>
              <summary>Arguments</summary>
              <pre className="console">{pretty(c.call.arguments)}</pre>
            </details>
            {c.status === "waiting" && onDecide && (
              <div className="tool-call-ask" role="group" aria-label={`Approve ${c.call.tool}`}>
                <span className="small">
                  {c.call.tool} {RISK_LABEL[c.call.risk]} and {NET_LABEL[c.call.network]}. Run it?
                </span>
                <span className="spacer" />
                <Button size="sm" variant="ghost" icon="x" onClick={() => onDecide(c.call.id, false)}>Deny</Button>
                <Button size="sm" variant="primary" icon="check" onClick={() => onDecide(c.call.id, true)}>Allow</Button>
              </div>
            )}
            {c.result !== null && (
              long ? (
                <details className="tool-call-result">
                  <summary>Result{c.seconds != null ? `, ${c.seconds.toFixed(1)} s` : ""} ({c.result.length.toLocaleString()} characters)</summary>
                  <pre className="console">{c.result}</pre>
                </details>
              ) : (
                <div className="tool-call-result">
                  <span className="small muted">Result{c.seconds != null && c.seconds > 0 ? `, ${c.seconds.toFixed(1)} s` : ""}</span>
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
