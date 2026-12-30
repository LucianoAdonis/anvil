import type { Skill, ToolNetwork, ToolPrereq, ToolRestriction, ToolRisk, ToolServerEntry, ToolServerSetting, ToolsView } from "../../lib/api";
import { missingTools, skillServers } from "./Skills";
import { msg, t } from "../../lib/i18n";

export interface AccessRow {
  id: string;
  name: string;
  entry: ToolServerEntry | null;
  setting: ToolServerSetting;
  network: ToolNetwork;
  risk: ToolRisk;
  problems: string[];
  warnings: string[];
  missing: string | null;
  ready: boolean;
}

// Prerequisites record Node rather than npx. A detected runtime does not imply the package is installed.
export function missingRuntime(entry: ToolServerEntry | null, checks: ToolPrereq[] | null) {
  const name = entry?.runtime === "binary" ? entry.command : entry?.runtime === "npx" ? "node" : entry?.runtime;
  return checks?.find(c => c.program === name && !c.found)?.label ?? null;
}

export function accessRows(view: ToolsView, checks: ToolPrereq[] | null): AccessRow[] {
  return view.config.servers.map(setting => {
    const id = setting.id;
    const entry = view.catalog.servers.find(s => s.id === id) ?? null;
    const name = entry?.name ?? setting.custom?.name ?? id;
    const network = view.network[id] ?? entry?.network ?? setting.custom?.network ?? "internet";
    const risk = entry?.risk ?? setting.custom?.risk ?? "execute";
    const missing = missingRuntime(entry, checks);
    const problems = view.problems[id] ?? [];
    const ready = setting.enabled && !missing && !problems.length;
    return { id, name, setting, entry, risk, network, missing, problems, warnings: view.warnings?.[id] ?? [], ready };
  });
}

export function changesFor(action: ToolRestriction, rows: AccessRow[]) {
  return rows.filter(r => action === "clear_exceptions" ? r.setting.auto_approve.length > 0
    : r.setting.enabled && r.network !== "local");
}

/** Explain which skills lose an alternative or switch servers after the reviewed change. */
export function skillChanges(skills: Skill[], available: string[], removed: string[]) {
  const next = available.filter(id => !removed.includes(id));
  return skills.flatMap(skill => {
    const before = skillServers(skill, available);
    if (!before.some(id => removed.includes(id))) return [];
    const missing = missingTools(skill, next);
    const after = skillServers(skill, next);
    return [{ name: skill.name, before, missing, after }];
  });
}

/** Counts only. No server or tool names, paths, runtime versions, URLs or environment data. */
export function countSummary(rows: AccessRow[]) {
  const enabled = rows.filter(r => r.setting.enabled);
  return [
    t("Anvil MCP settings"),
    t("Configured servers: {n}", { n: rows.length }),
    `Enabled: ${enabled.length}`,
    t("Enabled with setup issues: {n}", { n: enabled.filter(r => !r.ready).length }),
    t("Enabled network or cloud: {n}", { n: enabled.filter(r => r.network !== "local").length }),
    t("Enabled custom or unknown: {n}", { n: enabled.filter(r => !r.entry).length }),
    t("Enabled with folder grants: {n}", { n: enabled.filter(r => r.setting.dirs.length).length }),
    t("Enabled with write or code access: {n}", { n: enabled.filter(r => ["write", "execute"].includes(r.risk)).length }),
    t("All named exceptions: {reduce}", { reduce: rows.reduce((n,r) => n + r.setting.auto_approve.length, 0) }),
  ].join("\n");
}

export const FILTERS = {
  all: msg("All setups"), enabled: msg("Enabled"), setup: msg("Setup problems"), runtime: msg("Runtime missing"), network: msg("Network or cloud"),
  exceptions: msg("Named exceptions"), warnings: msg("Folder warnings"), keyless: msg("No API key needed"), archived: msg("Archived"),
};

export function matchesSetup(filter: keyof typeof FILTERS, entry: ToolServerEntry, row: AccessRow | undefined, checks: ToolPrereq[] | null) {
  switch (filter) {
    case "all": return true;
    case "enabled": return row?.setting.enabled;
    case "setup": return !!row?.problems.length;
    case "runtime": return !!missingRuntime(entry, checks);
    case "network": return (row?.network ?? entry.network) !== "local";
    case "exceptions": return !!row?.setting.auto_approve.length;
    case "warnings": return !!row?.warnings.length;
    case "keyless": return !entry.needs_api_key;
    case "archived": return entry.status === "archived";
  }
}
