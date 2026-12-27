// The browser preview has no local file scan. Apply the desktop screen to its
// synthetic inventory and leave the fixture untouched across repeat requests.
import { validScore } from "../components/discover/hubEvidence";
import type { HubCriterion, HubEntry, HubFilter, HubScreen, HubView } from "./api";

const rank = { fits: 0, tight: 1, offload: 2, too_big: 3 };
const downloads = (e: HubEntry) => e.model.popularity.hf_downloads_30d ?? 0;
const smallest = (e: HubEntry) => Math.min(...e.quants.map(q => q.bytes));

export function previewHub(view: HubView, filters: HubFilter = {}): HubView {
  const r = filters.requirements ?? {};
  const query = filters.query?.trim().toLowerCase();
  const screen: HubScreen = {
    licenses: [...new Set(view.entries.map(e => e.model.license))].sort(),
    labels: [...new Set(view.entries.flatMap(e => e.quants.map(q => q.label)))].sort(),
    models_before: 0, variants_before: 0, relax: {},
  };
  const score = (e: HubEntry) => validScore(e.model.scores.aa_intelligence, view);
  const entries: HubEntry[] = [];
  for (const e of view.entries) {
    const m = e.model;
    if (query && ![m.name, m.id, m.publisher, m.family, m.base_repo, m.gguf.repo].some(s => s.toLowerCase().includes(query))) continue;
    if (filters.strength && !m.strengths.includes(filters.strength)) continue;
    if (filters.fits_only && e.best_fit === "too_big") continue;
    if (filters.license && (filters.license === "permissive" ? !/^(mit|apache-2\.0)$/i.test(m.license) : filters.license !== m.license)) continue;
    screen.models_before++;
    screen.variants_before += e.quants.length;
    const problems: HubCriterion[] = [];
    if (r.scored && !score(e)) problems.push("scored");
    if (r.input && (!m.modalities.includes(r.input) || (r.input === "image" && !m.gguf.mmproj))) problems.push("input");
    if (r.min_context && (r.recommended ? Math.min(m.settings.context, m.context) : m.context) < r.min_context) problems.push("min_context");
    if (r.thinking && (r.thinking === "off" ? m.settings.thinking_default !== "off" || m.settings.thinking === "always" : m.settings.thinking !== r.thinking)) problems.push("thinking");
    if (r.runtime && (r.runtime === "mlx" ? !m.mlx?.length : !m[r.runtime])) problems.push("runtime");
    const release = new Set<HubCriterion>();
    const quants = e.quants.filter(q => {
      const issues = [...problems];
      const files = m.gguf.quants.find(v => v.label === q.label)?.files;
      if (r.quant && r.quant !== q.label) issues.push("quant");
      if (r.gpu && (q.fit === "too_big" || q.fit === "offload" || (r.gpu === "headroom" && q.fit !== "fits"))) issues.push("gpu");
      if (r.single && files?.length !== 1) issues.push("single");
      if (r.max_bytes != null && r.max_bytes < q.bytes) issues.push("max_bytes");
      if (r.library && r.library !== (q.inventory?.state ?? (q.downloaded ? "complete" : "missing"))) issues.push("library");
      if (filters.fits_only && q.fit === "too_big" && (r.quant || r.gpu || r.library || r.single || r.max_bytes != null)) issues.push("fits_only");
      if (issues.length === 1) release.add(issues[0]);
      return !issues.length;
    });
    if (quants.length) {
      entries.push({ ...e, quants, best_fit: quants.reduce((a,b) => rank[a.fit] <= rank[b.fit] ? a : b).fit });
    } else for (const rule of release) screen.relax[rule] = (screen.relax[rule] ?? 0) + 1;
  }
  const by = (a: HubEntry, b: HubEntry) => {
    switch (filters.sort) {
      case "fit": return rank[a.best_fit] - rank[b.best_fit] || downloads(b) - downloads(a);
      case "newest": return (b.model.released ?? "").localeCompare(a.model.released ?? "");
      case "popularity": return downloads(b) - downloads(a);
      case "size": return smallest(a) - smallest(b);
      default: return (score(b)?.value ?? -1) - (score(a)?.value ?? -1) || (score(a) ? downloads(b) - downloads(a) : 0);
    }
  };
  entries.sort((a,b) => by(a,b) || a.model.name.localeCompare(b.model.name));
  return { ...view, entries, screen, reference: view.frontier.find(f => f.id === filters.reference)?.id ?? view.reference };
}
