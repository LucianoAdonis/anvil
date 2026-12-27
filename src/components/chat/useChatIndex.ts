import { useCallback, useRef, useState } from "react";
import type { SavedChat } from "../../lib/api";

const validId = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(v);

/** Imported message IDs can be duplicated or contain arbitrary text. Isolate them on opening,
 * without storing a chat or putting those values into the navigation index. */
export function identifyMessages(chat: SavedChat): SavedChat {
  const taken = new Set(chat.messages.map(m => m.id));
  const seen = new Set<string>();
  let replacement = 0;
  const messages = chat.messages.map(m => {
    if (validId(m.id) && !seen.has(m.id)) {
      seen.add(m.id);
      return m;
    }
    let id: string;
    do { id = `import-${++replacement}`; } while (taken.has(id));
    taken.add(id);
    return { ...m, id };
  });
  return { ...chat, messages };
}

// Local navigation preferences live outside chat files, their exports, and model requests.
const KEY = "anvil.chat.index.v1";
interface Index {
  archived: Set<string>;
  bookmarks: Map<string, Set<string>>;
  parents: Map<string, string>;
}

function loadIndex(): Index {
  const empty: Index = { archived: new Set(), bookmarks: new Map(), parents: new Map() };
  try {
    const data = JSON.parse(localStorage.getItem(KEY) ?? "null");
    const ids = (v: unknown): string[] => Array.isArray(v) ? v.filter(validId) : [];
    const pairs = (v: unknown): [string, unknown][] => Array.isArray(v)
      ? v.filter(pair => Array.isArray(pair) && pair.length === 2 && validId(pair[0])) : [];
    return {
      archived: new Set(ids(data?.archived)),
      bookmarks: new Map(pairs(data?.bookmarks).map(([id, messages]) => [id, new Set(ids(messages))])),
      parents: new Map(pairs(data?.parents).filter((pair): pair is [string, string] => validId(pair[1]) && pair[0] !== pair[1])),
    };
  } catch { return empty; }
}

export function useChatIndex() {
  const [index, setIndex] = useState(loadIndex);
  const [temporary, setTemporary] = useState(false);
  const current = useRef(index);
  const change = useCallback((mutate: (next: Index) => void) => {
    const prev = current.current;
    const next = { archived: new Set(prev.archived), bookmarks: new Map(prev.bookmarks), parents: new Map(prev.parents) };
    mutate(next);
    current.current = next;
    setIndex(next);
    try {
      localStorage.setItem(KEY, JSON.stringify({
        archived: [...next.archived],
        bookmarks: [...next.bookmarks].map(([id, messages]) => [id, [...messages]]),
        parents: [...next.parents],
      }));
      setTemporary(false);
    } catch { setTemporary(true); }
  }, []);

  const toggleBookmark = useCallback((chatId: string, messageId: string) => change(next => {
    const marks = new Set(next.bookmarks.get(chatId));
    if (marks.has(messageId)) marks.delete(messageId);
    else marks.add(messageId);
    if (marks.size) next.bookmarks.set(chatId, marks);
    else next.bookmarks.delete(chatId);
  }), [change]);

  /** Edits and regenerations can replace several messages in one step. */
  const trimBookmarks = useCallback((chatId: string, messages: { id: string }[]) => {
    const marks = current.current.bookmarks.get(chatId);
    if (!marks?.size) return;
    const keep = new Set(messages.filter(m => marks.has(m.id)).map(m => m.id));
    if (keep.size === marks.size) return;
    change(next => {
      if (keep.size) next.bookmarks.set(chatId, keep);
      else next.bookmarks.delete(chatId);
    });
  }, [change]);

  const toggleArchive = useCallback((id: string) => change(next => {
    if (next.archived.has(id)) next.archived.delete(id);
    else next.archived.add(id);
  }), [change]);

  const recordBranch = useCallback((child: string, source: string) => {
    change(next => next.parents.set(child, source));
  }, [change]);

  /** Forget only a successfully removed chat. Undo restores that chat's own local references. */
  const forget = useCallback((id: string) => {
    const before = current.current;
    const links = [...before.parents].filter(([child, source]) => child === id || source === id);
    if (!before.archived.has(id) && !before.bookmarks.has(id) && !links.length) return;
    change(next => {
      next.archived.delete(id);
      next.bookmarks.delete(id);
      links.forEach(([child]) => next.parents.delete(child));
    });
    return () => change(next => {
      if (before.archived.has(id)) next.archived.add(id);
      const marks = before.bookmarks.get(id);
      if (marks) next.bookmarks.set(id, marks);
      links.forEach(([child, source]) => next.parents.set(child, source));
    });
  }, [change]);

  return { ...index, toggleBookmark, trimBookmarks, toggleArchive, recordBranch, forget, temporary };
}

export type ChatIndex = ReturnType<typeof useChatIndex>;
