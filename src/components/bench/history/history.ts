import { ENGINE_NAMES, type BenchResult } from "../../../lib/api";
import { chatDecode, raceKey, slotsOf, timings } from "../../../lib/timing";
import { endedEarly, isForced, repeatUnavailable } from "../logic";
import { msg } from "../../../lib/i18n";

/** A temporary drill-down in saved history. Search and filters can narrow it further. */
export type HistoryFocus = { kind: "race" | "family"; id: string } | { kind: "selection" };
export const INITIAL_FILTERS = {
  search: "", sort: "newest", from: "", through: "", engine: "", suite: "", type: "",
  requested: "", observed: "", slots: "", source: "", verdict: "", issue: "", pinned: false,
  focus: null as HistoryFocus | null,
};
export type HistoryFilters = typeof INITIAL_FILTERS;

export const ISSUE_LABELS = {
  any: msg("Any issue"), forced: msg("Thinking forced"), settings: msg("Settings mismatch"),
  early: msg("Ended early"), errors: msg("Request errors"), orphan: msg("Missing baseline"),
};
type Issue = keyof typeof ISSUE_LABELS;

function calendar(iso: string) {
  const date = new Date(/^\d{4}-\d\d-\d\d$/.test(iso) ? iso + "T00:00:00" : iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    time: date.getTime(),
    day: Number.isNaN(date.getTime()) ? "" : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
  };
}

/** Display metadata for browsing. Avoid indexing large response bodies, addresses and paths. */
export function buildHistory(results: BenchResult[]) {
  const byId = new Map(results.map(r => [r.id, r]));
  const marks = timings(results);
  const links = new Map<string, Set<string>>();
  const issueCounts = new Map<string, number>();
  function connect(from: string, to: string) {
    if (!links.has(from)) links.set(from, new Set());
    links.get(from)!.add(to);
  }
  const rows = results.map(r => {
    if (r.repeat_of && r.repeat_of !== r.id) {
      connect(r.id, r.repeat_of);
      connect(r.repeat_of, r.id);
    }
    const issues: Issue[] = [];
    if (isForced(r)) issues.push("forced");
    if (r.settings_not_verified) issues.push("settings");
    if (endedEarly(r).length) issues.push("early");
    if (r.scenarios.some(s => s.errors.length) || r.quality?.errors || r.tool_check?.errors || r.code_check?.errors
      || r.agents?.levels.some(l => l.errors || l.timeouts)) issues.push("errors");
    if (r.repeat_of && (r.repeat_of === r.id || !byId.has(r.repeat_of))) issues.push("orphan");
    if (issues.length || r.validity !== "valid") issues.push("any");
    for (const issue of issues) issueCounts.set(issue, (issueCounts.get(issue) ?? 0) + 1);
    const engine = ENGINE_NAMES[r.engine] ?? r.engine;
    const type = r.run_type ?? "suite";
    const source = r.source === "llmbench" || type === "imported" ? "llmbench" : repeatUnavailable(r) ? "network" : "local";
    const search = [
      r.model, r.id, r.label, r.engine, engine, r.engine_version, r.suite, type, r.profile?.name, r.engine_state?.quant,
      r.hardware?.cpu, r.hardware?.os, r.hardware?.gpus.join(" "), r.anvil_version, source,
    ].join(" ").toLowerCase();
    return {
      r, engine, type, source, issues, search, ...calendar(r.created_at),
      requested: r.thinking_requested || r.thinking || "default", observed: r.thinking_observed?.state || "unknown",
      slots: String(slotsOf(r) ?? "unknown"), race: marks.get(r.id)?.mark ? raceKey(r) : null,
    };
  });
  return { byId, marks, links, rows, issueCounts };
}
type HistoryIndex = ReturnType<typeof buildHistory>;

/** Traverse in both directions. Siblings can still share a baseline that was deleted. */
export function repeatFamily(index: HistoryIndex, id: string) {
  const seen = new Set([id]);
  for (const current of seen) {
    for (const link of index.links.get(current) ?? []) seen.add(link);
  }
  return new Set([...seen].filter(key => index.byId.has(key)));
}

const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The ordered list that selection and export act on, before the table is paged. */
export function filterHistory(index: HistoryIndex, f: HistoryFilters, pinned?: Set<string>, selected?: Set<string>) {
  const words = f.search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const focus = f.focus;
  const reference = focus?.kind === "race" ? index.rows.find(row => row.r.id === focus.id) : null;
  const family = focus?.kind === "family" ? repeatFamily(index, focus.id) : null;
  const matches = index.rows.filter(row => {
    const r = row.r;
    if (focus?.kind === "selection" && !selected?.has(r.id)) return false;
    if (focus?.kind === "race" && (!reference?.race || row.race !== reference.race)) return false;
    if (family && !family.has(r.id)) return false;
    if (f.pinned && !pinned?.has(r.id)) return false;
    if (f.engine && r.engine !== f.engine || f.suite && r.suite !== f.suite || f.verdict && r.validity !== f.verdict) return false;
    if (f.type && row.type !== f.type || f.source && row.source !== f.source || f.slots && row.slots !== f.slots) return false;
    if (f.requested && row.requested !== f.requested || f.observed && row.observed !== f.observed) return false;
    if (f.issue && !row.issues.includes(f.issue as Issue)) return false;
    if ((f.from || f.through) && (!row.day || f.from && row.day < f.from || f.through && row.day > f.through)) return false;
    return words.every(word => row.search.includes(word));
  });
  matches.sort((a, b) => {
    let order = 0;
    if (f.sort === "model") order = collate.compare(a.r.model, b.r.model);
    if (f.sort === "engine") order = collate.compare(a.engine, b.engine);
    if (f.sort === "suite") order = collate.compare(a.r.suite, b.r.suite);
    // A speed sort is only offered inside a single like-for-like timing group.
    if (f.sort === "decode" && reference?.race) order = chatDecode(b.r)! - chatDecode(a.r)!;
    if (order) return order;
    if (!a.day || !b.day) return Number(!a.day) - Number(!b.day);
    return f.sort === "oldest" ? a.time - b.time : b.time - a.time;
  });
  return matches.map(row => row.r);
}
