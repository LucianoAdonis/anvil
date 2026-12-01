// Export benchmark results as files: JSON (the results as Anvil stores them, already free of
// model paths and server addresses), Markdown (the same report as the result detail) or the
// llmbench format (one file per result, as `result_export_llmbench` writes it).
import { api, benchApi, type BenchResult } from "../../lib/api";

/** Save text as a file through the browser (works in the Tauri webview too). */
export function download(name: string, text: string) {
  const type = name.endsWith(".md") ? "text/markdown" : "application/json";
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export type ResultExportFormat = "json" | "markdown" | "llmbench";

export const EXPORT_LABEL: Record<ResultExportFormat, string> = {
  json: "JSON",
  markdown: "Markdown",
  llmbench: "llmbench format",
};

function stamp(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
}

/** Save the given results in one format. Returns how many files were written. */
export async function exportResults(results: BenchResult[], format: ResultExportFormat, save: (name: string, text: string) => void = download): Promise<number> {
  if (results.length === 0) return 0;
  const single = results.length === 1 ? results[0].id : null;
  if (format === "json") {
    const text = JSON.stringify(single ? results[0] : { schema: "anvil-results/1", results }, null, 2);
    save(single ? `${single}.json` : `anvil-results-${stamp()}.json`, text);
    return 1;
  }
  if (format === "markdown") {
    const parts: string[] = [];
    for (const r of results) parts.push(await api.resultMarkdown(r.id, null));
    save(single ? `${single}.md` : `anvil-results-${stamp()}.md`, parts.join("\n\n---\n\n"));
    return 1;
  }
  // llmbench reads one result per file.
  for (const r of results) save(`${r.id}.llmbench.json`, await benchApi.resultExportLlmbench(r.id));
  return results.length;
}
