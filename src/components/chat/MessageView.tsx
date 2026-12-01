// One message in the thread: Markdown for replies and for your own messages (with your line
// breaks kept), attachments, reasoning, speed readout and actions (copy, edit and resend,
// regenerate, delete).
import { lazy, memo, Suspense } from "react";
import type { ChatAvatar, StoredMessage } from "../../lib/api";
import { seconds, tps } from "../../lib/format";
import { hardBreaks, modelLabel } from "../../lib/chatView";
import { Icon } from "../ui";
import { AvatarView } from "./Avatar";
import { CopyButton } from "./CopyButton";
import { ToolCalls } from "../tools/ToolCalls";

// The Markdown renderer (and its highlighter grammars) loads with the first message, not at start-up.
const Markdown = lazy(() => import("./Markdown"));

export const MessageView = memo(function MessageView({ m, streaming, isLastReply, disabled, avatar, onEdit, onRegenerate, onDelete, onDecide }: {
  m: StoredMessage;
  streaming: boolean;
  isLastReply: boolean;
  disabled: boolean;
  /** How this side is drawn (the app's or the chat's avatar). */
  avatar?: ChatAvatar | null;
  onEdit: (m: StoredMessage) => void;
  onRegenerate: () => void;
  onDelete?: (m: StoredMessage) => void;
  /** Answer a tool call waiting for approval (only passed while this reply is running). */
  onDecide?: (callId: string, allow: boolean) => void;
}) {
  const user = m.role === "user";
  const st = m.stats;
  // A reply saved with nothing in it and no outcome: Anvil closed (or crashed) while it was written.
  const interrupted = !user && !streaming && !m.content && !m.error && !st && !(m.tool_calls && m.tool_calls.length);
  const text = user ? hardBreaks(m.content) : m.content;
  return (
    <div className={`msg ${m.role}`}>
      <AvatarView avatar={avatar} role={m.role} />
      <div className="msg-body">
        <div className="bubble">
          <span className="role" title={user ? undefined : m.model ?? undefined}>{user ? "You" : modelLabel(m.model) || "Assistant"}</span>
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
            <Suspense fallback={<p className="plain-text">{m.content}</p>}><Markdown text={text} /></Suspense>
          ) : streaming && !m.error ? (
            <span className="typing" role="status" aria-label="Generating"><i /><i /><i /></span>
          ) : interrupted ? (
            <p className="small muted">This reply was interrupted before it finished. Regenerate to ask again.</p>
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
        {!streaming && (m.content || m.error || interrupted) && (
          <div className="msg-actions">
            {m.content && <CopyButton text={m.content} label="Copy" className="msg-action" />}
            {user && <button type="button" className="msg-action" disabled={disabled} onClick={() => onEdit(m)}><Icon name="pencil" size={13} /><span>Edit</span></button>}
            {!user && isLastReply && <button type="button" className="msg-action" disabled={disabled} onClick={onRegenerate} title="Regenerate (Ctrl+Shift+G)"><Icon name="refresh" size={13} /><span>Regenerate</span></button>}
            {onDelete && (
              <button type="button" className="msg-action danger" disabled={disabled} onClick={() => onDelete(m)} aria-label={user ? "Delete this message" : "Delete this reply"} title="Delete (you can undo)">
                <Icon name="trash" size={13} /><span>Delete</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
