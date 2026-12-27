// Sample MCP configuration for the browser preview. No local filesystem access or IPC.
import type { ToolDraft, ToolServerSetting, ToolsView } from "./api";

export function previewDraft(view: ToolsView, setting: ToolServerSetting): ToolDraft {
  const entry = view.catalog.servers.find(e => e.id === setting.id);
  const problems: string[] = [];
  const network = entry?.network ?? setting.custom?.network ?? "internet";
  for (const v of entry?.env ?? []) {
    if (v.required && !v.default && !setting.env[v.name]?.trim()) problems.push(`Set ${v.name}.`);
  }
  if (entry?.args.some(a => a === "{dirs}" || a === "{dir}") && !setting.dirs.length) problems.push("Choose a folder.");
  if (entry?.args.includes("{dirs}") && setting.extra_args.length) problems.push("Use Allowed folders for every folder.");
  if (entry?.args.includes("{file}") && !setting.file) problems.push("Choose a file.");
  const args = (entry?.args ?? setting.custom?.args ?? []).flatMap(a => {
    if (a === "{dirs}") return setting.dirs;
    if (a === "{dir}") return setting.dirs.slice(0, 1);
    return a === "{file}" ? setting.file ?? "" : a;
  });
  args.splice(entry?.runtime === "docker" ? args.length - 1 : args.length, 0, ...setting.extra_args);
  const line = [entry?.command ?? setting.custom?.command, ...args].join(" ");
  return {
    id: setting.id, env: Object.keys(setting.env), network, line: problems.length ? null : line,
    problems, warnings: ["Browser example only. The desktop app checks folders and destinations."],
  };
}

export function previewSetup(view: ToolsView, servers: ToolServerSetting[]): ToolsView {
  const drafts = servers.map(s => previewDraft(view, s));
  return {
    ...view, revision: `${view.revision}+`, config: { ...view.config, servers },
    network: Object.fromEntries(drafts.map(d => [d.id, d.network])),
    problems: Object.fromEntries(drafts.map(d => [d.id, d.problems])),
  };
}
