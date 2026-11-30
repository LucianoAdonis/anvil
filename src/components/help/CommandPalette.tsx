import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Icon, type IconName } from "../ui";

export interface PaletteItem {
  id: string;
  label: string;
  group: "Pages" | "Actions" | "Glossary";
  icon?: IconName;
  /** Extra words that should match (other names, descriptions). */
  keywords?: string;
  hint?: string;
  /** Display keys of the matching shortcut. */
  keys?: string[];
  run: () => void;
}

/** Score `query` against `text`: whole-word and prefix matches first, then in-order letters. 0 = no match. */
export function scoreMatch(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const t = text.toLowerCase();
  if (t.startsWith(q)) return 100;
  const word = t.indexOf(` ${q}`);
  if (word >= 0) return 80 - Math.min(word, 30) / 10;
  if (t.includes(q)) return 60;
  let i = 0;
  for (const c of t) if (c === q[i]) i++;
  return i === q.length ? 20 : 0;
}

export function filterPalette(items: PaletteItem[], query: string, limit = 40): PaletteItem[] {
  if (!query.trim()) return items.filter((i) => i.group !== "Glossary").slice(0, limit);
  return items
    .map((item) => ({ item, s: Math.max(scoreMatch(query, item.label) + (item.group === "Glossary" ? 0 : 5), scoreMatch(query, item.keywords ?? "") * 0.7) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.item);
}

/** Ctrl+K: type to jump to a page, run an action or look up a term. Arrows move, Enter runs. */
export function CommandPalette({ items, onClose }: { items: PaletteItem[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const shown = useMemo(() => filterPalette(items, query), [items, query]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => previous?.focus?.();
  }, []);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  function run(item: PaletteItem | undefined) {
    if (!item) return;
    onClose();
    item.run();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (shown.length ? (a + 1) % shown.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (shown.length ? (a - 1 + shown.length) % shown.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(shown[active]);
    } else if (e.key === "Tab") {
      e.preventDefault();
    }
  }

  let lastGroup = "";
  return (
    <div className="overlay palette-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette" onKeyDown={onKeyDown}>
        <div className="palette-input">
          <Icon name="search" size={17} />
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
            aria-label="Type a page, an action or a term"
            placeholder="Go to a page, run an action, look up a term..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd>Esc</kbd>
        </div>
        <ul className="palette-list" role="listbox" id={listId} ref={list}>
          {shown.length === 0 && <li className="palette-empty">Nothing matches "{query}".</li>}
          {shown.map((item, i) => {
            const header = item.group !== lastGroup ? item.group : null;
            lastGroup = item.group;
            return (
              <li key={item.id} role="presentation">
                {header && <div className="palette-group" aria-hidden="true">{header}</div>}
                <div
                  id={`${listId}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  className="palette-item"
                  onMouseMove={() => setActive(i)}
                  onMouseDown={(e) => { e.preventDefault(); run(item); }}
                >
                  <Icon name={item.icon ?? (item.group === "Glossary" ? "info" : "zap")} size={16} />
                  <span className="palette-label">{item.label}</span>
                  {item.hint && <span className="palette-hint">{item.hint}</span>}
                  {item.keys && <span className="kbd-row">{item.keys.map((k) => <kbd key={k}>{k}</kbd>)}</span>}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="palette-foot small muted">
          <span><kbd>Up</kbd> <kbd>Down</kbd> to move</span>
          <span><kbd>Enter</kbd> to run</span>
          <span><kbd>?</kbd> all shortcuts</span>
        </div>
      </div>
    </div>
  );
}
