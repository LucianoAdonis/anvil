import { msg, t } from "../../lib/i18n";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, Icon, type IconName } from "../ui";
import { useDialogFocus } from "../ui/Overlay";
import { useGoTo } from "../../lib/nav";
import { api } from "../../lib/api";
import { paletteRuns } from "./paletteRuns";

export interface PaletteItem {
  id: string;
  label: string;
  group: "Pages" | "Actions" | "Settings" | "Profiles" | "Glossary" | "Other benchmarks" | "Saved runs" | "Repeat this test";
  confirm?: string;
  icon?: IconName;
  /** Extra words that should match (other names, descriptions). */
  keywords?: string;
  hint?: string;
  detail?: string;
  /** Display keys of the matching shortcut. */
  keys?: string[];
  run: () => void;
}

/**
 * Score `query` against `text`: prefix, then word start, then substring, then (for three or more
 * letters, and only when `loose`) the letters in order. 0 = no match.
 */
export function scoreMatch(query: string, text: string, loose = true): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const hay = text.toLowerCase();
  if (hay.startsWith(q)) return 100;
  const word = hay.indexOf(` ${q}`);
  if (word >= 0) return 80 - Math.min(word, 30) / 10;
  if (hay.includes(q)) return 60;
  if (!loose || q.length < 3) return 0;
  let i = 0;
  for (const c of hay) if (c === q[i]) i++;
  return i === q.length ? 20 : 0;
}

export function filterPalette(items: PaletteItem[], query: string, limit = 40): PaletteItem[] {
  if (!query.trim()) return items.filter((i) => i.group !== "Glossary" && i.group !== "Other benchmarks").slice(0, limit);
  const parts = query.trim().toLowerCase().split(/\s+/);
  const scored = items
    .map((item) => {
      const label = scoreMatch(query, item.label);
      const text = [item.label, item.keywords, item.hint].join(" ").toLowerCase();
      const words = parts.length > 1 && parts.every(term => text.includes(term))
        ? 55 : scoreMatch(query, item.keywords ?? "", false) * 0.7;
      return { item, s: Math.max(label ? label + (item.group === "Glossary" || item.group === "Other benchmarks" ? 0 : 5) : 0, words) };
    })
    .filter((x) => x.s > 0);
  // Keep each group together, groups ordered by their best match.
  const best = new Map<string, number>();
  for (const x of scored) best.set(x.item.group, Math.max(best.get(x.item.group) ?? 0, x.s));
  return scored
    .sort((a, b) => (best.get(b.item.group)! - best.get(a.item.group)!) || (a.item.group < b.item.group ? -1 : a.item.group > b.item.group ? 1 : 0) || b.s - a.s)
    .slice(0, limit)
    .map((x) => x.item);
}

const FAVORITES = "anvil.palette.favorites.v1";
const PRIVATE = "anvil.palette.private.v1";
const persistent = (item: PaletteItem) => ["Settings", "Glossary", "Pages", "Actions"].includes(item.group) && !item.confirm;
const ALL = "All" as const;
type Scope = "All" | "Favorites" | PaletteItem["group"];
const scopes = [msg("All"), msg("Favorites"), msg("Pages"), msg("Actions"), msg("Settings"), msg("Glossary"), msg("Other benchmarks"), msg("Profiles"), msg("Saved runs"), msg("Repeat this test")] as Scope[];

const LOCAL_SCOPES: Scope[] = ["Profiles", "Saved runs", "Repeat this test"];

export function privatePalette() {
  try { return localStorage.getItem(PRIVATE) === "1"; }
  catch { return false; }
}

function readFavorites(items: PaletteItem[]): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(FAVORITES) ?? "[]");
    if (!Array.isArray(ids)) return [];
    const allowed = new Set(items.filter(persistent).map(item => item.id));
    return Array.from(new Set(ids.filter(id => allowed.has(id)))).slice(0, 12);
  } catch { return []; }
}

interface PaletteProps {
  items: PaletteItem[];
  onClose: () => void;
  hideLocal?: boolean;
  setHideLocal?: (value: boolean) => void;
}

/** Saved run summaries are requested only in the corresponding category, then
 * discarded on exit. Favorites contain built-in command identifiers only. */
export function CommandPalette({ items, onClose, hideLocal = false, setHideLocal }: PaletteProps) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("All");
  const [favorites, setFavorites] = useState(() => readFavorites(items));
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState<PaletteItem | null>(null);
  const [active, setActive] = useState(0);
  const [limit, setLimit] = useState(40);
  const [history, setHistory] = useState<{ scope: Scope; options: PaletteItem[]; error?: string } | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const goTo = useGoTo();
  const saved = scope === "Saved runs" || scope === "Repeat this test";
  const loading = saved && history?.scope !== scope;

  useDialogFocus(dialog, () => pending ? setPending(null) : onClose());
  useEffect(() => {
    if (pending) cancel.current?.focus();
    else input.current?.focus();
  }, [pending]);
  useEffect(() => {
    setHistory(null);
    if (hideLocal || !saved) return;
    let live = true;
    api.resultsSummaries().then(rows => {
      if (live) setHistory({ scope, options: paletteRuns(rows, scope === "Repeat this test", goTo) });
    }).catch(() => {
      if (live) setHistory({ scope, options: [], error: t("Could not read saved results. Reopen this category to retry.") });
    });
    return () => { live = false; };
  }, [hideLocal, saved, scope, goTo]);

  const matches = useMemo(() => {
    const source = hideLocal ? items.filter(item => item.group !== "Profiles") : items;
    if (saved) return history?.scope === scope && !hideLocal ? history.options : [];
    if (scope === "Favorites") return favorites.flatMap(id => source.filter(item => item.id === id));
    if (scope !== "All") return source.filter(item => item.group === scope);
    return source;
  }, [scope, items, favorites, hideLocal, saved, history]);
  const ranked = useMemo(() => query.trim() || scope === "All"
    ? filterPalette(matches, query, limit + 1) : matches.slice(0, limit + 1), [matches, query, scope, limit]);
  const shown = ranked.slice(0, limit);
  const current = shown[active];
  const favorite = current && favorites.includes(current.id);
  const storeNotice = t("Device preferences are unavailable. Changes may be lost when you close the palette.");
  const reset = () => { setActive(0); setLimit(40); setNotice(""); if (list.current) list.current.scrollTop = 0; };
  const switchScope = (next: Scope) => {
    reset();
    setScope(next);
    setQuery("");
    input.current?.focus();
  };
  function toggleLocal() {
    switchScope(ALL);
    setHideLocal?.(!hideLocal);
    try { localStorage.setItem(PRIVATE, hideLocal ? "0" : "1"); }
    catch { setNotice(storeNotice); }
  }
  function toggleFavorite() {
    if (!current || !persistent(current)) return;
    if (!favorite && favorites.length >= 12) { setNotice(t("Remove a favorite before adding another. You can keep 12.")); return; }
    const next = favorite ? favorites.filter(id => id !== current.id) : [...favorites, current.id];
    setFavorites(next);
    if (scope === "Favorites") setActive(Math.max(0, Math.min(active, next.length - 1)));
    setNotice(favorite ? t("Removed from favorites.") : t("Added to favorites."));
    try { localStorage.setItem(FAVORITES, JSON.stringify(next)); }
    catch { setNotice(storeNotice); }
    input.current?.focus();
  }

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, scope]);

  function run(item: PaletteItem | undefined) {
    if (!item) return;
    if (item.confirm) { setPending(item); return; }
    onClose();
    item.run();
  }

  function more() {
    setActive(limit);
    setLimit(limit + 40);
    input.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.target !== input.current) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (active === limit - 1 && ranked.length > limit) more();
      else setActive(a => shown.length ? (a + 1) % shown.length : 0);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(a => shown.length ? (a - 1 + shown.length) % shown.length : 0);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) run(current);
    }
  }

  let lastGroup = "";
  return (
    <div className="overlay palette-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialog} className="palette" role="dialog" aria-modal="true" aria-label={t("Command palette")} onKeyDown={onKeyDown}>
        {pending ? <div className="stack palette-confirm">
          <strong>{pending.label}</strong>
          <p>{pending.confirm}</p>
          <div className="row">
            <Button ref={cancel} onClick={() => setPending(null)}>{t("Cancel")}</Button>
            <Button variant="primary" onClick={() => { onClose(); pending.run(); }}>{t("Confirm action")}</Button>
          </div>
        </div> : <>
        <div className="palette-input">
          <select aria-label={t("Search category")} value={scope} onChange={e => switchScope(e.target.value as Scope)}>
            {scopes.filter(s => !hideLocal || !LOCAL_SCOPES.includes(s)).map(s => <option key={s} value={s}>{t(s)}</option>)}
          </select>
          <Icon name="search" size={17} />
          <input
            data-autofocus
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
            aria-label={t("Type a page, an action or a term")}
            placeholder={saved ? t("Model, engine, date or status...") : t("Page, action or term...")}
            value={query}
            onChange={(e) => { reset(); setQuery(e.target.value); }}
          />
          <kbd>Esc</kbd>
        </div>
        <ul className="palette-list" role="listbox" id={listId} ref={list}>
          {shown.length === 0 && <li className="palette-empty" role="presentation"><span role="status">
            {loading ? t("Reading local history...") : saved && history?.error ? history.error
              : query ? <>{t("Nothing matches \"{query}\".", { query })}</> : scope === "Favorites" ? t("Select a built-in action and choose Add favorite.")
              : saved ? t("No matching saved runs.") : t("No actions available.")}
          </span></li>}
          {shown.map((item, i) => {
            const header = item.group !== lastGroup ? item.group : null;
            lastGroup = item.group;
            return (
              <li key={item.id} role="presentation">
                {header && <div className="palette-group" aria-hidden="true">{t(header)}</div>}
                <div
                  id={`${listId}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  className="palette-item"
                  onMouseMove={() => setActive(i)}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => run(item)}
                >
                  <Icon name={item.icon ?? (item.group === "Glossary" ? "info" : "zap")} size={16} />
                  <span className="palette-label">{item.label}{item.detail && <span className="palette-detail">{item.detail}</span>}</span>
                  {item.hint && <span className="palette-hint">{item.hint}</span>}
                  {item.keys && <span className="kbd-row">{item.keys.map((k) => <kbd key={k}>{k}</kbd>)}</span>}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="palette-foot small muted">
          {ranked.length > limit && <Button size="sm" onClick={more}>{t("Show more")}</Button>}
          {current && persistent(current) && <Button size="sm" variant="ghost" onClick={toggleFavorite}>{favorite ? t("Remove favorite") : t("Add favorite")}</Button>}
          {setHideLocal && <Button size="sm" variant="ghost" aria-pressed={hideLocal} onClick={toggleLocal}>{hideLocal ? t("Show local entries") : t("Hide local entries")}</Button>}
          <span>{saved && scope === "Repeat this test" ? t("Enter opens a preview") : t("↑ ↓ to move · Enter to select")}</span>
        </div>
        {notice && <div role="status" className="small palette-notice">{notice}</div>}
        </>}
      </div>
    </div>
  );
}
