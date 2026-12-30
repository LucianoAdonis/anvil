import { useEffect, useMemo, useState, type RefObject } from "react";
import type { StoredMessage } from "../../lib/api";
import { Button } from "../ui";
import { TextPreview } from "./LocalAttachment";
import { msg, t } from "../../lib/i18n";

const filters = [
  ["", msg("All messages")], ["user", msg("My prompts")], ["assistant", msg("Replies")], ["bookmarks", msg("Bookmarks")],
  ["files", msg("Attachments")], ["tools", msg("Tool activity")], ["code", msg("Code blocks")], ["problems", msg("Errors or interruptions")],
];

function accepts(m: StoredMessage, filter: string, bookmarks?: Set<string>) {
  switch (filter) {
    case "user":
    case "assistant": return m.role === filter;
    case "bookmarks": return bookmarks?.has(m.id);
    case "files": return m.attachments.length > 0;
    case "tools": return !!m.tool_calls?.length;
    case "code": return /^ {0,3}(`{3,}|~{3,})/m.test(m.content);
    case "problems": return m.error || m.stats?.finish_reason === "length" || m.stats?.finish_reason === "cancelled"
      || (m.role === "assistant" && !m.content && !m.stats && !m.tool_calls?.length)
      || m.tool_calls?.some(entry => (entry.type === "result" && !entry.ok) || (entry.type === "finished" && entry.reason !== "answered"));
    default: return true;
  }
}

function speaker(m: StoredMessage) {
  return m.role === "user" ? t("You") : t("Assistant");
}

/** Match what was said or attached by name. Never inspect reasoning, files, or tool payloads. */
function snippet(m: StoredMessage, needle: string) {
  for (const value of [m.content, ...m.attachments.map(a => a.name)]) {
    if (!value) continue;
    const pos = needle ? value.toLowerCase().indexOf(needle) : 0;
    if (pos >= 0) return { value, pos };
  }
  return needle ? null : { value: m.error || "No message text", pos: 0 };
}

export function ThreadNavigator({ messages, hiddenId, bookmarks, initial, findRef, onJump, onClose, onQuote }: {
  messages: StoredMessage[];
  hiddenId?: string;
  bookmarks?: Set<string>;
  initial: string;
  findRef: RefObject<HTMLInputElement | null>;
  onJump: (id: string | null) => void;
  onClose: () => void;
  onQuote: (text: string) => void;
}) {
  const [search, setSearch] = useState(initial);
  const [filter, setFilter] = useState("");
  const [target, setTarget] = useState("");
  const [included, setIncluded] = useState(new Set<string>());
  const [review, setReview] = useState(false);
  const needle = search.trim().toLowerCase();
  const matches = useMemo(() => messages.flatMap((m, i) => {
    if (m.id === hiddenId || !accepts(m, filter, bookmarks)) return [];
    const result = snippet(m, needle);
    return result ? [{ ...result, m, number: i + 1 }] : [];
  }), [messages, hiddenId, filter, bookmarks, needle]);
  const at = Math.max(0, matches.findIndex(item => item.m.id === target));
  const hit = matches[at];
  const id = hit?.m.id;
  const canInclude = !!hit?.m.content.trim();
  const selected = messages.filter(m => m.id !== hiddenId && included.has(m.id) && m.content.trim());
  const excerpt = review ? selected.map(m => `**${speaker(m)}**\n\n${m.content}`).join("\n\n") : "";
  const end = hit ? hit.pos + needle.length : 0;

  useEffect(() => onJump(id ?? null), [id, onJump]);

  function step(by: number) {
    if (matches.length) setTarget(matches[(at + by + matches.length) % matches.length].m.id);
  }

  function toggle() {
    if (!canInclude) return;
    const next = new Set(included);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setIncluded(next);
  }

  return (
    <section className="thread-tools" aria-label={t("Conversation navigator")} onKeyDown={e => {
      if (e.key === "Escape" && !review) { e.stopPropagation(); e.preventDefault(); onClose(); }
    }}>
      <div className="thread-controls">
        <input type="search" aria-label={t("Find in this chat")} placeholder={t("Text or file name")} value={search}
          ref={findRef} autoFocus onChange={e => { setSearch(e.target.value); setTarget(""); }}
          onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); step(e.shiftKey ? -1 : 1); } }} />
        <select aria-label={t("Show messages")} value={filter} onChange={e => { setFilter(e.target.value); setTarget(""); }}>
          {filters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <span className="small subtle" role="status">{hit ? t("{at} of {n}", { at: at + 1, n: matches.length }) : t("No matching messages")}</span>
        <Button variant="ghost" size="sm" aria-label={t("Previous match")} title={t("Previous (Shift+Enter)")} disabled={matches.length < 2} onClick={() => step(-1)}>↑</Button>
        <Button variant="ghost" size="sm" aria-label={t("Next match")} title={t("Next (Enter)")} disabled={matches.length < 2} onClick={() => step(1)}>↓</Button>
        <Button variant="ghost" size="sm" icon="x" aria-label={t("Close navigator")} onClick={onClose} />
      </div>
      {hit && (
        <div className="thread-snippet small">
          <select aria-label={t("Jump to matching message")} value={id} onChange={e => setTarget(e.target.value)}>
            {matches.map(item => <option key={item.m.id} value={item.m.id}>{item.number} · {speaker(item.m)}</option>)}
          </select>
          <span className="truncate">
            {hit.pos > 40 ? `…${hit.value.slice(Math.max(0, hit.pos - 40), hit.pos)}` : hit.value.slice(Math.max(0, hit.pos - 40), hit.pos)}
            {needle && <mark>{hit.value.slice(hit.pos, end)}</mark>}
            {hit.value.length > end + 80 ? `${hit.value.slice(end, end + 80)}…` : hit.value.slice(end, end + 80)}
          </span>
        </div>
      )}
      {(canInclude || selected.length > 0) && (
        <div className="thread-controls">
          {canInclude && <Button size="sm" aria-pressed={included.has(id)} onClick={toggle}>{t("Include in excerpt")}</Button>}
          {selected.length > 0 && <>
            <Button size="sm" onClick={() => setReview(true)}>{t("Review excerpt ({n})", { n: selected.length })}</Button>
            <Button size="sm" variant="ghost" onClick={() => setIncluded(new Set())}>{t("Clear selection")}</Button>
          </>}
        </div>
      )}
      {review && (
        <TextPreview title={t("Review excerpt")} label={t("Excerpt text")} text={excerpt} copyLabel={t("Copy excerpt")} onClose={() => setReview(false)}
          action={<Button variant="primary" disabled={!excerpt} onClick={() => onQuote(excerpt)}>{t("Add quote to draft")}</Button>}>
          <p className="small subtle">{t("Only the selected messages, in order. Files, reasoning and tool activity are left out. Check for private details before sharing.")}</p>
        </TextPreview>
      )}
    </section>
  );
}
