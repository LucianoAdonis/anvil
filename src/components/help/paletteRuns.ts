import { ENGINE_NAMES, type BenchResult } from "../../lib/api";
import { paletteModel } from "../../lib/paletteActions";
import { dateTime } from "../../lib/format";
import type { GoTo } from "../../lib/nav";
import { repeatUnavailable } from "../bench/logic";
import type { PaletteItem } from "./CommandPalette";
import { t } from "../../lib/i18n";

/** A local search index for an explicit history query. Keep full paths, addresses,
 * profiles, arbitrary notes, run IDs and response content out of the searchable fields. */
export function paletteRuns(rows: BenchResult[], repeat: boolean, goTo: GoTo): PaletteItem[] {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  const out: PaletteItem[] = [];
  const when = (r: BenchResult) => Date.parse(r.created_at) || 0;
  const ordered = [...rows].sort((a, b) => when(b) - when(a));
  for (const r of ordered) {
    if (!r.id || counts.get(r.id) !== 1 || (repeat && (repeatUnavailable(r) || (r.source && r.source !== "anvil")))) continue;
    const name = paletteModel(r.model);
    const engine = ENGINE_NAMES[r.engine] ?? t("Other engine");
    const suite = r.quality ? t("Quality") : r.tool_check ? t("Tool check") : r.code_check ? t("Code check")
      : r.agents ? "Multi-agent" : r.run_type === "thinking-pair" ? t("Thinking pair")
      : r.run_type === "imported" ? t("Import") : /^(quick|standard|deep|parallel-sweep|multi-agent)$/.test(r.suite) ? r.suite : t("Other test");
    const choice = r.thinking_requested || r.thinking;
    const requested = choice === "on" || choice === "off" ? choice : "default";
    const observed = r.thinking_observed?.state;
    const state = observed && ["on", "off", "mixed"].includes(observed) ? observed : "unknown";
    const detail = `${t("Thinking {requested} requested", { requested })} · ${t("{state} observed", { state })} · ${r.validity}`;
    const time = when(r) ? dateTime(r.created_at) : t("Undated");
    const prefix = repeat ? "repeat" : "result";
    const words = [suite, engine, time, detail, r.repeat_of ? "repeat" : "original"];
    out.push({
      id: prefix + "-" + out.length, group: repeat ? "Repeat this test" : "Saved runs",
      label: name + " · " + engine + " · " + suite, hint: time, detail,
      icon: repeat ? "refresh" : "benchmarks", keywords: words.filter(Boolean).join(" "),
      run: () => goTo("benchmarks", prefix + ":" + r.id),
    });
  }
  return out;
}
