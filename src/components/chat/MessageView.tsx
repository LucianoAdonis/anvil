// One message in the thread: Markdown for replies and for your own messages (with your line
// breaks kept), attachments, reasoning, speed readout and actions (copy, edit and resend,
// regenerate, delete).
import { t, useLang } from "../../lib/i18n";
import { lazy, memo, Suspense, useRef } from "react";
import type { ChatAvatar, ChatStats, Delivery, StoredMessage } from "../../lib/api";
import { errorText, num, seconds, tps } from "../../lib/format";
import { hardBreaks, modelLabel } from "../../lib/chatView";
import { answersOf } from "../../lib/answers";
import { Icon, Menu, type MenuEntry } from "../ui";
import { AvatarView } from "./Avatar";
import { LocalAttachment } from "./LocalAttachment";
import { CopyButton } from "./CopyButton";
import { ToolCalls } from "../tools/ToolCalls";
import { charsPerToken } from "../../lib/chatPace";
import { richCopy } from "../../lib/richCopy";
import { useExperience } from "../../lib/experience";
import { usePacedText } from "./usePacedText";
import { useDelivery } from "./useDelivery";
import { splitParagraphs } from "../../lib/chatDelivery";

// The Markdown renderer (and its highlighter grammars) loads with the first message, not at start-up.
const Markdown = lazy(() => import("./Markdown"));

export const MessageView = memo(function MessageView({ m, streaming, isLastReply, disabled, matched, bookmarked, onBookmark, onBranch, canBranch, avatar, onEdit, onRegenerate, onDelete, onDecide, others, onAnswer, onCompare, pace = 0, delivery = null, split = false, onPaceDone, onShowAll, onReveal }: {
  m: StoredMessage;
  streaming: boolean;
  isLastReply: boolean;
  disabled: boolean;
  matched?: boolean;
  bookmarked?: boolean;
  onBookmark?: (m: StoredMessage) => void;
  onBranch?: (id: string) => void;
  canBranch?: boolean;
  /** How this side is drawn (the app's or the chat's avatar). */
  avatar?: ChatAvatar | null;
  onEdit: (m: StoredMessage) => void;
  onRegenerate: () => void;
  onDelete?: (m: StoredMessage) => void;
  /** Other models that can answer the same message (only passed for the last reply). */
  others?: MenuEntry[];
  /** Show answer number `i` of this reply instead (only passed while it can change). */
  onAnswer?: (m: StoredMessage, i: number) => void;
  /** Show this reply's answers side by side. */
  onCompare?: (id: string) => void;
  /** Answer a tool call waiting for approval (only passed while this reply is running). */
  onDecide?: (callId: string, allow: boolean) => void;
  /** Reading pace this reply is being revealed at (tokens per second); 0 shows it all. */
  pace?: number;
  /** Whole-message delivery this reply is being delivered with (src/lib/chatDelivery.ts). */
  delivery?: Delivery | null;
  /** Show the reply as one bubble per paragraph (the chat delivers by paragraph). */
  split?: boolean;
  /** The paced reveal caught up with a finished reply. */
  onPaceDone?: (id: string) => void;
  /** Show the rest of a paced reply now. */
  onShowAll?: (id: string) => void;
  /** More of a paced reply became visible (to follow it with the scroll). */
  onReveal?: () => void;
}) {
  useLang();
  const { showBasics } = useExperience();
  const body = useRef<HTMLDivElement>(null);
  const user = m.role === "user";
  const { answers, shown } = answersOf(m);
  const st = m.stats;
  const whole = !user && delivery ? delivery : null;
  const paced = usePacedText(m.content, user || whole ? 0 : pace, charsPerToken(m.content, st?.completion_tokens), !streaming, () => onPaceDone?.(m.id), onReveal);
  const startedAt = Number.isFinite(Date.parse(m.created_at)) ? Math.min(Date.parse(m.created_at), Date.now()) : Date.now();
  const delivered = useDelivery(m.content, !streaming, whole, startedAt, () => onPaceDone?.(m.id), onReveal);
  // While a whole-message delivery runs, stats, errors and actions wait for the last part.
  const holding = !!whole && delivered.pending;
  // A reply saved with nothing in it and no outcome: Anvil closed (or crashed) while it was written.
  const interrupted = !user && !streaming && !m.content && !m.error && !st && !(m.tool_calls && m.tool_calls.length);
  const text = user ? hardBreaks(m.content) : whole ? delivered.parts.join("\n\n") : paced.text;
  // Paragraph bubbles: the delivered parts while delivering, else the reply's own paragraphs.
  const bubbles = !user && (whole?.split || (split && !whole)) ? (whole ? delivered.parts : splitParagraphs(m.content)) : null;
  const first = bubbles ? bubbles[0] ?? "" : text;
  const rest = bubbles ? bubbles.slice(1) : [];
  const typing = (
    <span className="typing typing-labelled" role="status" aria-label={whole ? t("Typing") : t("Generating")}>
      {whole && <span className="typing-text">{t("typing")}</span>}<i /><i /><i />
    </span>
  );
  const footer = (
    <>
      {paced.revealing && (
        <div className="pace-row">
          <Icon name="clock" size={12} />
          <span>{paced.behind > 0 ? t("Shown at {pace} tok/s, the model is {behind} tokens ahead", { pace, behind: paced.behind }) : t("Shown at {pace} tok/s", { pace })}</span>
          <button type="button" className="link-button" onClick={() => onShowAll?.(m.id)}>{t("Show all")}</button>
        </div>
      )}
      {holding && (
        <div className="pace-row">
          <Icon name="clock" size={12} />
          <span>{streaming ? t("Writing the whole reply before showing it") : t("The rest arrives in a moment")}</span>
          <button type="button" className="link-button" onClick={() => onShowAll?.(m.id)}>{t("Show all")}</button>
        </div>
      )}
      {st && !holding && (st.ttft_s != null || st.seconds > 0 || st.finish_reason) && (
        <div className="stats" aria-label={t("Reply speed")}>
          <span title={t("How fast the model wrote this reply")}><Icon name="zap" size={12} /> {m.pace ? t("model {tokens_per_s} tok/s", { tokens_per_s: tps(st.tokens_per_s) }) : `${tps(st.tokens_per_s)} tok/s`}</span>
          {m.pace ? <span title={t("The reading pace this reply was shown at")}>{t("shown at {pace} tok/s", { pace: m.pace })}</span> : null}
          <span>TTFT {seconds(st.ttft_s)}</span>
          {st.completion_tokens != null && <span>{t("{completion_tokens} tokens", { completion_tokens: st.completion_tokens })}</span>}
          <span>{seconds(st.seconds)}</span>
          {st.finish_reason === "length" && <span className="warn-text">{t("cut at max tokens")}</span>}
          {st.finish_reason === "cancelled" && <span>{t("stopped")}</span>}
        </div>
      )}
      {st && !holding && <ContextLine stats={st} />}
      {m.error && !holding && <p className="error">{errorText(m.error)}</p>}
    </>
  );
  return (
    // aria-busy while the reply is written or revealed: the log announces the finished reply once.
    <div data-message-id={m.id} className={`msg ${m.role}${matched ? " thread-match" : ""}${bookmarked ? " bookmarked" : ""}`} aria-busy={!user && (streaming || paced.revealing || holding) ? true : undefined}>
      <AvatarView avatar={avatar} role={m.role} />
      <div className="msg-body" ref={body}>
        <div className="bubble">
          <span className="role" title={user ? undefined : m.model ?? undefined}>{user ? t("You") : modelLabel(m.model) || t("Assistant")}</span>
          {m.attachments.length > 0 && (
            <ul className="msg-attachments">
              {m.attachments.map((a, i) => (
                <li key={i} className={a.kind}>
                  <LocalAttachment file={a} />
                </li>
              ))}
            </ul>
          )}
          {m.reasoning.trim() !== "" && (
            <details className="reasoning" open={streaming && m.content === ""}>
              <summary><Icon name="chevronRight" size={12} />{t("Reasoning")}</summary>
              <p>{m.reasoning}</p>
            </details>
          )}
          {m.tool_calls && m.tool_calls.length > 0 && <ToolCalls events={m.tool_calls} onDecide={streaming ? onDecide : undefined} live={streaming} />}
          {first ? (
            <Suspense fallback={<p className="plain-text">{first}</p>}><Markdown text={first} /></Suspense>
          ) : (streaming || paced.revealing || holding) && !m.error ? (
            typing
          ) : interrupted ? (
            <p className="small muted">{t("This reply was interrupted before it finished. Regenerate to ask again.")}</p>
          ) : null}
          {rest.length === 0 && !(first && holding) && footer}
        </div>
        {rest.map((part, i) => (
          <div key={i} className="bubble bubble-more">
            <Suspense fallback={<p className="plain-text">{part}</p>}><Markdown text={part} /></Suspense>
            {i === rest.length - 1 && !holding && footer}
          </div>
        ))}
        {first && holding && (
          <div className="bubble bubble-more bubble-typing">
            {typing}
            {footer}
          </div>
        )}
        {!streaming && !paced.revealing && !holding && (m.content || m.error || interrupted || m.attachments.length > 0 || !!m.tool_calls?.length) && (
          <div className={answers.length > 1 ? "msg-actions stay" : "msg-actions"}>
            {answers.length > 1 && (
              <span className="msg-answers">
                {onAnswer && <button type="button" className="msg-action flip" disabled={disabled || shown === 0} aria-label={t("Previous answer")} title={t("Previous answer")} onClick={() => onAnswer(m, shown - 1)}><Icon name="chevronRight" size={13} /></button>}
                <span>{t("Answer {n} of {of}", { n: shown + 1, of: answers.length })}</span>
                {onAnswer && <button type="button" className="msg-action" disabled={disabled || shown === answers.length - 1} aria-label={t("Next answer")} title={t("Next answer")} onClick={() => onAnswer(m, shown + 1)}><Icon name="chevronRight" size={13} /></button>}
                {onCompare && <button type="button" className="msg-action" onClick={() => onCompare(m.id)}><Icon name="compare" size={13} /><span>{t("Compare")}</span></button>}
              </span>
            )}
            {m.content && <CopyButton text={m.content} rich={user ? undefined : () => richCopy(body.current)} label={t("Copy")} title={user ? undefined : t("Copy with its formatting, for an email or a document")} className="msg-action" />}
            {m.content && !user && !showBasics && <CopyButton text={m.content} label={t("Copy Markdown")} title={t("Copy as the model wrote it, with the Markdown marks")} className="msg-action" />}
            {onBookmark && (
              <button type="button" className="msg-action" aria-label={t("Bookmark message")} aria-pressed={!!bookmarked}
                title={bookmarked ? t("Remove bookmark") : t("Bookmark message")} onClick={() => onBookmark(m)}>
                <Icon name="heart" size={13} /><span>{bookmarked ? t("Bookmarked") : t("Bookmark")}</span>
              </button>
            )}
            {onBranch && (
              <button type="button" className="msg-action" aria-label={t("Branch here")}
                title={canBranch ? t("Start a separate chat from here") : t("Wait for the reply to finish")}
                disabled={!canBranch} onClick={() => onBranch(m.id)}>
                <Icon name="layers" size={13} /><span>{t("Branch")}</span>
              </button>
            )}
            {user && <button type="button" className="msg-action" disabled={disabled} onClick={() => onEdit(m)}><Icon name="pencil" size={13} /><span>{t("Edit")}</span></button>}
            {!user && isLastReply && <button type="button" className="msg-action" disabled={disabled} onClick={onRegenerate} title={t("Regenerate (Ctrl+Shift+G)")}><Icon name="refresh" size={13} /><span>{t("Regenerate")}</span></button>}
            {others && others.length > 0 && <Menu label={t("Ask another model")} icon="sparkles" buttonLabel={t("Ask another model")} variant="ghost" className="msg-menu" items={disabled ? others.map((o) => ({ ...o, disabled: true })) : others} />}
            {onDelete && (
              <button type="button" className="msg-action danger" disabled={disabled} onClick={() => onDelete(m)} aria-label={user ? t("Delete this message") : t("Delete this reply")} title={t("Delete (you can undo)")}>
                <Icon name="trash" size={13} /><span>{t("Delete")}</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

/** "Prompt 4,100 tokens, 3,900 from cache (95%)" and, opened, what filled the context. */
export function ContextLine({ stats }: { stats: ChatStats }) {
  const c = stats.context;
  const prompt = stats.prompt_tokens ?? null;
  const cached = stats.cached_tokens ?? null;
  if (!c && prompt === null) return null;
  const n = (x: number) => num(x);
  const share = prompt && cached !== null ? Math.round((cached / prompt) * 100) : null;
  const summary = prompt !== null
    ? [
        t("Prompt {prompt} tokens", { prompt: n(prompt) }),
        cached !== null && t("{cached} from cache ({share}%)", { cached: n(cached), share: share ?? 0 }),
        stats.prompt_seconds != null && t("read in {prompt_seconds}", { prompt_seconds: seconds(stats.prompt_seconds) }),
      ].filter(Boolean).join(", ")
    : t("Prompt about {tools} tokens", { tools: n(c ? c.system + c.memories + c.history + c.newest + (c.tools ?? 0) : 0) });
  const parts: [string, number][] = c ? ([[t("System prompt"), c.system], [t("Memories"), c.memories], [t("Tool descriptions"), c.tools ?? 0], [t("Earlier messages"), c.history], [t("This message"), c.newest]] as [string, number][]).filter(([, v]) => v > 0) : [];
  return (
    <details className="context-line">
      <summary title={t("What the engine read before answering")}>{summary}</summary>
      {c && (
        <ul aria-label={t("What filled the context")}>
          {parts.map(([label, v]) => <li key={label}><span>{label}</span> <span>{t("about {v}", { v: n(v) })}</span></li>)}
          {c.tools_full && c.tools && c.tools_full > c.tools ? <li><span>{t("Saved by loading tools and skills on request")}</span> <span>{t("about {tools}", { tools: n(c.tools_full - c.tools) })}</span></li> : null}
          {c.dropped > 0 && <li><span>{t("Left out to fit")}</span> <span>{c.dropped === 1 ? t("1 older message") : t("{dropped} older messages", { dropped: c.dropped })}</span></li>}
        </ul>
      )}
      {prompt !== null && cached !== null && prompt > 0 && cached / prompt < 0.5 && c && c.history > c.newest && (
        <p className="muted">{t("Most of the prompt was read again. The start of the conversation changed since the last reply, or the engine keeps no prompt cache.")}</p>
      )}
    </details>
  );
}
