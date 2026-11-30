// One message in the thread: Markdown for replies, attachments, reasoning, speed readout and
// actions (copy, edit and resend, regenerate).
import { lazy, memo, Suspense } from "react";
import type { StoredMessage } from "../../lib/api";
import { seconds, tps } from "../../lib/format";
import { Icon } from "../ui";
import { CopyButton } from "./CopyButton";
import { ToolCalls } from "../tools/ToolCalls";

// The Markdown renderer (and its highlighter grammars) loads with the first reply, not at start-up.
const Markdown = lazy(() => import("./Markdown"));

export const MessageView = memo(function MessageView({ m, streaming, isLastReply, disabled, onEdit, onRegenerate, onDecide }: {
  m: StoredMessage;
  streaming: boolean;
  isLastReply: boolean;
  disabled: boolean;
  onEdit: (m: StoredMessage) => void;
  onRegenerate: () => void;
  /** Answer a tool call waiting for approval (only passed while this reply is running). */
  onDecide?: (callId: string, allow: boolean) => void;
}) {
  const user = m.role === "user";
  const st = m.stats;
  return (
    <div className={`msg ${m.role}`}>
      <span className={`avatar ${m.role}`} aria-hidden="true">
        {user ? <Icon name="user" size={15} /> : <Icon name="anvil" size={17} />}
      </span>
      <div className="msg-body">
        <div className="bubble">
          <span className="role">{user ? "You" : m.model || "Assistant"}</span>
          {m.attachments.length > 0 && (
            <ul className="msg-attachments">
              {m.attachments.map((a, i) => (
                <li key={i} className={a.kind}>
                  {a.kind === "image" ? <img src={a.data} alt={a.name} /> : <><Icon name="file" size={13} /> {a.name}</>}
                </li>
              ))}
            </ul>
          )}
          {m.reasoning.trim() !== "" && (
            <details className="reasoning" open={streaming && m.content === ""}>
              <summary><Icon name="chevronRight" size={12} />Reasoning</summary>
              <p>{m.reasoning}</p>
            </details>
          )}
          {m.tool_calls && m.tool_calls.length > 0 && <ToolCalls events={m.tool_calls} onDecide={streaming ? onDecide : undefined} live={streaming} />}
          {m.content ? (
            user ? <p>{m.content}</p> : <Suspense fallback={<p>{m.content}</p>}><Markdown text={m.content} /></Suspense>
          ) : streaming && !m.error ? (
            <span className="typing" role="status" aria-label="Generating"><i /><i /><i /></span>
          ) : null}
          {st && (
            <div className="stats" aria-label="Reply speed">
              <span><Icon name="zap" size={12} /> {tps(st.tokens_per_s)} tok/s</span>
              <span>TTFT {seconds(st.ttft_s)}</span>
              {st.completion_tokens != null && <span>{st.completion_tokens} tokens</span>}
              <span>{seconds(st.seconds)}</span>
              {st.finish_reason === "length" && <span className="warn-text">cut at max tokens</span>}
              {st.finish_reason === "cancelled" && <span>stopped</span>}
            </div>
          )}
          {m.error && <p className="error">{m.error}</p>}
        </div>
        {!streaming && (m.content || m.error) && (
          <div className="msg-actions">
            {m.content && <CopyButton text={m.content} label="Copy" className="msg-action" />}
            {user && <button type="button" className="msg-action" disabled={disabled} onClick={() => onEdit(m)}><Icon name="pencil" size={13} /><span>Edit</span></button>}
            {!user && isLastReply && <button type="button" className="msg-action" disabled={disabled} onClick={onRegenerate} title="Regenerate (Ctrl+Shift+G)"><Icon name="refresh" size={13} /><span>Regenerate</span></button>}
          </div>
        )}
      </div>
    </div>
  );
});
