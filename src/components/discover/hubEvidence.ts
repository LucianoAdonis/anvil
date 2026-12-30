import { t } from "../../lib/i18n";
import type { HubScore, HubView } from "../../lib/api";

/** External links are user-initiated and restricted to the listed publishers.
 * Never expose a query string, a custom origin or a stored file path. */
export function repoHref(repo: string) {
  const parts = repo.split("/");
  return parts.length === 2 && parts.every(p => /^[\w.-]{1,96}$/.test(p) && p !== "." && p !== "..")
    ? "https://huggingface.co/" + repo : null;
}

export function sourceHref(value: string, section: "models" | "evaluations") {
  const base = `https://artificialanalysis.ai/${section}/`;
  const slug = value.startsWith(base) ? value.slice(base.length) : "";
  return /^[a-zA-Z0-9._-]+$/.test(slug) && slug !== "." && slug !== ".." ? value : null;
}

export function catalogDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

/** Mirrors hub::screen::comparable for display and development fixtures.
 * A missing score must never appear as zero, even to screen readers. */
export function scoreIssue(s: HubScore | null, view: HubView) {
  if (!s) return t("No score supplied");
  if (!Number.isFinite(s.value) || s.value < 0 || s.value > 100 || !s.variant.trim()) return t("Incomplete score or variant");
  if (!s.index_version.trim() || s.index_version !== view.index.version) return t("Different index version");
  if (!sourceHref(s.source_url, "models")) return t("Unrecognized score source");
  if (!catalogDate(view.updated) || !catalogDate(s.as_of) || s.as_of > view.updated) return t("Inconsistent score date");
  return null;
}

export function validScore(s: HubScore | null, view: HubView) {
  return scoreIssue(s, view) ? null : s;
}
