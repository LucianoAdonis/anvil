// "Report a problem": writes the diagnostics file (redacted, Settings > About), copies it to
// the clipboard, shows it in its folder, and opens a GitHub bug report with the version and
// system filled in. Nothing is sent: the user reads the file and pastes what they want.
import { api, chatApi } from "./api";

export const ISSUES_URL = "https://github.com/LucianoAdonis/anvil/issues/new";

const OS_NAME: Record<string, string> = { windows: "Windows", macos: "macOS", linux: "Linux" };

/** The Area choices of .github/ISSUE_TEMPLATE/bug_report.yml. */
export type IssueArea = "Engines" | "Models / library" | "Hugging Face downloads" | "Profiles" | "Benchmarks" | "Hardware" | "Settings" | "CLI" | "Installer / updates" | "Other";

/** The bug report form with what Anvil knows already. Pure. */
export function issueUrl(o: { version?: string | null; os?: string | null; area?: IssueArea; what?: string; logs?: string }): string {
  const q = new URLSearchParams({ template: "bug_report.yml" });
  if (o.what) q.set("what", o.what.slice(0, 1500));
  if (o.area) q.set("area", o.area);
  if (o.version) q.set("version", o.version);
  if (o.os) q.set("os", OS_NAME[o.os] ?? o.os);
  if (o.logs) q.set("logs", o.logs.slice(0, 2000));
  return `${ISSUES_URL}?${q.toString()}`;
}

export interface ReportResult {
  /** The diagnostics file, when it could be written. */
  path: string | null;
  copied: boolean;
}

/** Write the diagnostics file, copy it, show it, and open the bug report form. */
export async function reportProblem(o: { area?: IssueArea; what?: string; logs?: string } = {}): Promise<ReportResult> {
  const info = await api.appInfo().catch(() => null);
  let path: string | null = null;
  let copied = false;
  try {
    const b = await api.diagnosticsBundle();
    path = b.path;
    try {
      await navigator.clipboard?.writeText(b.text);
      copied = !!navigator.clipboard;
    } catch {
      copied = false;
    }
    await api.revealPath(b.path).catch(() => {});
  } catch {
    // The form opens anyway; the user can attach logs by hand.
  }
  await chatApi.openLink(issueUrl({ version: info?.version, os: info?.os, ...o }));
  return { path, copied };
}
