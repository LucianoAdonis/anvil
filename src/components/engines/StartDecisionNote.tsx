// The start guard's answer, shown the same way on every start path (src/lib/startOutcome.ts):
// before a start, what it will do; after a refusal, why, with "Use port N" and "Replace"; after a
// start, that nothing was started when it was already running, or the guard's note.
import { t } from "../../lib/i18n";
import type { ModelActionOutcome, StartDecision, StartedEngine } from "../../lib/api";
import { decisionLine, outcomeLine, refusalOf, startedLine, type NoteLine, type Refusal } from "../../lib/startOutcome";
import { Button, Notice } from "../ui";

/** A worded outcome as a notice in its tone (or plain text inside another notice, `inline`),
 *  with the guard's facts after it. */
export function LineNote({ line, inline }: { line: NoteLine; inline?: boolean }) {
  const body = (
    <>
      {line.text}
      {line.detail && <> <span className="small">{line.detail}</span></>}
    </>
  );
  return inline ? <span className="small">{body}</span> : <Notice tone={line.tone}>{body}</Notice>;
}

/** Why a start was refused, and the ways forward: a free port, or stopping Anvil's run that is in
 *  the way. Either button acts at once: it starts again, or plans again where a plan is shown. */
export function RefusalNote({ refusal, busy, onUsePort, onReplace }: {
  refusal: Refusal;
  busy?: boolean;
  onUsePort?: (port: number) => void;
  onReplace?: () => void;
}) {
  const port = refusal.suggestedPort;
  return (
    <Notice tone="warn">
      <div className="stack" style={{ gap: 8 }}>
        <span>{refusal.reason}</span>
        {((port != null && onUsePort) || (refusal.canReplace && onReplace)) && (
          <div className="row" style={{ gap: 8 }}>
            {port != null && onUsePort && (
              <Button size="sm" variant="primary" icon="play" loading={busy} onClick={() => onUsePort(port)}>{t("Use port {port}", { port })}</Button>
            )}
            {refusal.canReplace && onReplace && (
              <Button size="sm" variant="danger" icon="refresh" disabled={busy} onClick={onReplace}>{t("Replace")}</Button>
            )}
          </div>
        )}
      </div>
    </Notice>
  );
}

/** What a start would do, in one line: start on port N, already serving it (Use it), load into
 *  the running server, or refused with the reason and its buttons. */
export function DecisionNote({ decision, model, busy, onUseIt, onUsePort, onReplace }: {
  decision: StartDecision;
  /** A model was asked for. */
  model?: boolean;
  busy?: boolean;
  onUseIt?: () => void;
  onUsePort?: (port: number) => void;
  onReplace?: () => void;
}) {
  const refusal = refusalOf(decision);
  if (refusal) return <RefusalNote refusal={refusal} busy={busy} onUsePort={onUsePort} onReplace={onReplace} />;
  const line = decisionLine(decision, { model });
  return (
    <div className="row" style={{ gap: 8, flexWrap: "nowrap", alignItems: "center" }} aria-label={t("What Start will do")}>
      <div style={{ flex: 1, minWidth: 0 }}><LineNote line={line} /></div>
      {decision.action === "reuse" && onUseIt && <Button size="sm" variant="primary" icon="check" loading={busy} onClick={onUseIt}>{t("Use it")}</Button>}
    </div>
  );
}

/** After a start command: nothing was started (it was already running), or the guard's note.
 *  Renders nothing when there is nothing to add. `inline`: plain text inside another notice. */
export function StartedNote({ started, inline }: { started: Pick<StartedEngine, "reused" | "note"> | null | undefined; inline?: boolean }) {
  const line = started ? startedLine(started) : null;
  return line ? <LineNote line={line} inline={inline} /> : null;
}

/** After a load or run: its message, "nothing was started" when it was already served, and the
 *  guard's note when it adds something. */
export function OutcomeNote({ outcome, inline }: { outcome: Pick<ModelActionOutcome, "message" | "reused" | "note">; inline?: boolean }) {
  return <LineNote line={outcomeLine(outcome)} inline={inline} />;
}
