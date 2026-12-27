import { useCallback, useRef, useState } from "react";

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
    const ids = (v: unknown): string[] => Array.isArray(v) ? v.filter(id => typeof id === "string") : [];
    const pairs = (v: unknown): [string, unknown][] => Array.isArray(v)
      ? v.filter(pair => Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string") : [];
    return {
      archived: new Set(ids(data?.archived)),
      bookmarks: new Map(pairs(data?.bookmarks).map(([id, messages]) => [id, new Set(ids(messages))])),
      parents: new Map(pairs(data?.parents).filter((pair): pair is [string, string] => typeof pair[1] === "string")),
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

  return { ...index, toggleBookmark, toggleArchive, recordBranch, forget, temporary };
}

export type ChatIndex = ReturnType<typeof useChatIndex>;
