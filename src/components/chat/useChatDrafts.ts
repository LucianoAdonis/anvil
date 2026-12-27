import { useCallback, useRef, useState } from "react";
import type { ChatAttachment, SavedChat, StoredMessage } from "../../lib/api";

interface Composition {
  input: string;
  attachments: ChatAttachment[];
}
interface Draft extends Composition {
  editingId: string | null;
  /** A regular draft underneath an edit, restored on Cancel or Resend. */
  resume?: Composition;
  /** A never-sent chat has no file to open. Retain just that empty chat in memory. */
  blank?: SavedChat;
}

const EMPTY: Draft = { input: "", attachments: [], editingId: null };

/** Keep unsent text and files scoped to one conversation in memory, never in browser storage. */
export function useChatDrafts(id: string) {
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const latest = useRef(drafts);
  const peek = useCallback((key: string) => latest.current.get(key), []);
  const put = useCallback((key: string, value?: Draft) => {
    const next = new Map(latest.current);
    if (value && (value.input || value.attachments.length || value.editingId)) next.set(key, value);
    else next.delete(key);
    latest.current = next;
    setDrafts(next);
  }, []);

  const rememberBlank = useCallback((chat: SavedChat) => {
    const pending = peek(chat.id);
    if (pending && !chat.created_at && !chat.messages.length) put(chat.id, { ...pending, blank: chat });
  }, [peek, put]);

  const editDraft = useCallback((m: StoredMessage) => {
    const before = peek(id);
    const resume = before?.editingId ? before.resume : before;
    put(id, { editingId: m.id, input: m.content, attachments: m.attachments, resume });
  }, [id, peek, put]);

  const clearDraft = useCallback(() => {
    const resume = peek(id)?.resume;
    put(id, resume ? { ...resume, editingId: null } : undefined);
  }, [id, peek, put]);

  const setInput = useCallback((input: string) => put(id, { ...(peek(id) ?? EMPTY), input }), [id, peek, put]);
  const setAttachments = useCallback((fn: (files: ChatAttachment[]) => ChatAttachment[]) => {
    const current = peek(id) ?? EMPTY;
    put(id, { ...current, attachments: fn(current.attachments) });
  }, [id, peek, put]);

  return {
    ...(drafts.get(id) ?? EMPTY),
    drafts, setInput, setAttachments, editDraft, clearDraft, rememberBlank, put, peek,
  };
}

export type ChatDrafts = ReturnType<typeof useChatDrafts>["drafts"];
