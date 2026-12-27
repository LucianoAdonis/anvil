import { useMemo, useRef, useState } from "react";
import type { BenchResult } from "../../../lib/api";
import { chatDecode } from "../../../lib/timing";
import { buildHistory, filterHistory, INITIAL_FILTERS, type HistoryFilters, type HistoryFocus } from "./history";

const PINS_KEY = "anvil.history.pins.v1";
function loadPins(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(PINS_KEY) ?? "[]");
    if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === "string"));
  } catch { /* Malformed or unavailable storage. Browsing still works. */ }
  return new Set();
}

function toggle(ids: Set<string>, id: string) {
  const next = new Set(ids);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Keep browsing separate from the saved records. Only pinned result IDs persist on this device. */
export function useRunHistory(results: BenchResult[]) {
  const index = useMemo(() => buildHistory(results), [results]);
  const [savedPins, setSavedPins] = useState(loadPins);
  const latestPins = useRef(savedPins);
  const [pinError, setPinError] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [chartOpen, setChartOpen] = useState<boolean | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const previous = useRef({ filters: INITIAL_FILTERS, pageIndex: 0 });

  // An external refresh can remove a file between checking it and opening the export menu.
  const checkedIds = useMemo(() => new Set([...checked].filter(id => index.byId.has(id))), [index, checked]);
  const pins = useMemo(() => new Set([...savedPins].filter(id => index.byId.has(id))), [index, savedPins]);
  // Checking a row should not re-sort a large history unless it changes which rows match.
  const pinFilter = filters.pinned ? pins : undefined;
  const selection = filters.focus?.kind === "selection" ? checkedIds : undefined;
  const matching = useMemo(() => filterHistory(index, filters, pinFilter, selection), [index, filters, pinFilter, selection]);
  const pages = Math.ceil(matching.length / pageSize);
  const page = Math.max(0, Math.min(pageIndex, pages - 1));
  const start = page * pageSize;
  const shown = matching.slice(start, start + pageSize);
  const chart = shown.filter(r => chatDecode(r) != null);
  const showChart = chartOpen ?? matching.length <= 8;
  const hasFilters = Object.entries(filters).some(([key, value]) => key !== "sort" && key !== "focus" && !!value);

  function update(patch: Partial<HistoryFilters>) {
    setFilters(current => ({ ...current, ...patch }));
    setPageIndex(0);
  }

  function savePins(next: Set<string>) {
    latestPins.current = next;
    setSavedPins(next);
    try {
      localStorage.setItem(PINS_KEY, JSON.stringify([...next]));
      setPinError(false);
    } catch {
      setPinError(true);
    }
  }

  function showPage(next: number) {
    setPageIndex(next);
    toolbar.current?.focus({ preventScroll: true });
    toolbar.current?.scrollIntoView?.({ block: "start" });
  }

  function drillDown(focus: HistoryFocus) {
    if (!filters.focus) previous.current = { filters, pageIndex: page };
    const sort = focus.kind === "family" ? "oldest" : focus.kind === "race" ? "decode" : "newest";
    setFilters({ ...INITIAL_FILTERS, focus, sort });
    showPage(0);
  }

  function goBack() {
    setFilters(previous.current.filters);
    showPage(previous.current.pageIndex);
  }

  function forget(id: string) {
    // A delete can finish after the user pins another run or switches views.
    setChecked(current => current.has(id) ? toggle(current, id) : current);
    if (latestPins.current.has(id)) savePins(toggle(latestPins.current, id));
    const restore = previous.current.filters;
    setFilters(current => current.focus && current.focus.kind !== "selection" && current.focus.id === id
      ? restore : current);
  }

  function selectMatches() {
    const next = new Set(checkedIds);
    const all = matching.every(r => next.has(r.id));
    for (const r of matching) {
      if (all) next.delete(r.id);
      else next.add(r.id);
    }
    setChecked(next);
  }

  return {
    index, filters, update, hasFilters, filtered: hasFilters || !!filters.focus, matching, shown, toolbar, chart, showChart,
    toggleChart: () => setChartOpen(!showChart),
    page, pageSize, pages, start, showPage, resize: (size: number) => { setPageSize(size); setPageIndex(0); },
    pins, pinError, togglePin: (id: string) => savePins(toggle(pins, id)),
    checkedIds, toggleCheck: (id: string) => setChecked(toggle(checkedIds, id)), selectMatches,
    clearSelection: () => { setChecked(new Set()); if (filters.focus?.kind === "selection") goBack(); },
    drillDown, goBack, forget,
  };
}

export type RunHistory = ReturnType<typeof useRunHistory>;
