import type { ChangeIntent, PerformanceLimits } from "../../lib/api";
import { msg, t } from "../../lib/i18n";

export const changeNames: Record<ChangeIntent, string> = {
  slots: msg("Change parallel slots"), build: msg("Update the engine"), context: msg("Change context size"),
  cache: msg("Change KV precision"), control: msg("Repeat without changing the setup"),
};
export const choices = { keep: msg("Keep change"), undo: msg("Revert change"), retry: msg("Test again") };
export type Choice = keyof typeof choices;

export interface Plan {
  baseline: string;
  stamp: string;
  intent: ChangeIntent;
  limits: PerformanceLimits;
  saved: number;
  decision: { choice: Choice; repeat: string; stamp: string; saved: number } | null;
}
export const plansKey = "anvil.changePlans.v1";
export const maxPlans = 40;
const digest = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
export const safeRun = (s: unknown): s is string => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(s);
const time = (n: number) => Number.isSafeInteger(n) && n > 0 && n < 8.64e15;
const exact = (v: object, keys: string[]) => v && Object.keys(v).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(v, k));
export function validLimits(limits: PerformanceLimits) {
  const values = [limits.first_ms, limits.reply_ms, limits.min_tps].filter(n => n !== null);
  return limits.scenario === null && Number.isInteger(limits.meet) && limits.meet >= 1 && limits.meet <= 100 &&
    values.length > 0 && values.every(n => Number.isFinite(n) && n > 0 && n <= 1e9);
}
function valid(p: Plan) {
  if (!exact(p, ["baseline", "stamp", "intent", "limits", "saved", "decision"])) return false;
  const d = p.decision;
  return safeRun(p.baseline) && digest(p.stamp) && typeof p.intent === "string" && Object.prototype.hasOwnProperty.call(changeNames, p.intent) &&
    time(p.saved) && exact(p.limits, ["first_ms", "reply_ms", "min_tps", "meet", "scenario"]) && validLimits(p.limits) &&
    (d === null || (exact(d, ["choice", "repeat", "stamp", "saved"]) && safeRun(d.repeat) && d.repeat !== p.baseline &&
      time(d.saved) && digest(d.stamp) && typeof d.choice === "string" && Object.prototype.hasOwnProperty.call(choices, d.choice)));
}
export function readPlans() {
  try {
    const raw = localStorage.getItem(plansKey);
    const plans: Plan[] = raw === null ? [] : JSON.parse(raw);
    if (Array.isArray(plans) && plans.length <= maxPlans && plans.every(valid) &&
        new Set(plans.map(p => p.baseline)).size === plans.length) return { raw, plans };
  } catch { /* Preserve unreadable records. */ }
  return null;
}
export function writePlans(raw: string | null, plans: Plan[]) {
  if (localStorage.getItem(plansKey) !== raw) throw new Error(t("Plans changed elsewhere. Reopen Change plans before saving."));
  if (plans.length > maxPlans || !plans.every(valid)) throw new Error(t("Could not validate this plan."));
  const next = JSON.stringify(plans);
  localStorage.setItem(plansKey, next);
  return { raw: next, plans };
}
