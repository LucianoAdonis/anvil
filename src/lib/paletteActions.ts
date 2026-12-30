import { api, type EngineRun, type Profile, type RouterModelView, type RouterStatus } from "./api";
import { modelLabel } from "./chatView";
import { t } from "./i18n";

/** Only the basename is useful in local search. Do not accidentally index a URL,
 * port, query, UNC host or credential from a model field. */
export function paletteModel(value: string) {
  const raw = value.trim().replace(/^[a-z]:[\\/]/i, "");
  if (!raw || /[:?&#@=]|\d+\.\d+\.\d+\.\d+|^[\\/]{2}/.test(raw)) return t("Model");
  const label = modelLabel(raw);
  return label && !/[\\/]/.test(label) ? label : t("Model");
}

// Only a one-use reference travels through the Intent event. No raw flags or
// environment values are dispatched or written to storage.
let next = 0;
let pending: { id: string; profile: Profile } | null = null;

export function profileStartIntent(profile: Profile) {
  const id = "confirmed-start:" + ++next;
  pending = { id, profile };
  window.setTimeout(() => { if (pending?.id === id) pending = null; }, 15000);
  return id;
}

export function consumeProfileStart(id: string) {
  if (id !== pending?.id) return null;
  const profile = pending.profile;
  pending = null;
  return profile;
}

export function sameProfile(expected: Profile, fresh: Profile[]) {
  const match = fresh.filter(p => p.name === expected.name);
  return match.length === 1 && JSON.stringify(match[0]) === JSON.stringify(expected);
}

/** A router key alone survives restarts. Bind a local action to the observed
 * process, loaded state, model and any mapped profile, then recheck on confirm. */
export function routerAction(status: RouterStatus, model: RouterModelView, runs: EngineRun[], profiles: Profile[]) {
  function identity(rs: RouterStatus, all: EngineRun[], saved: Profile[]) {
    const owners = all.filter(r => r.key === rs.key && r.state === "running" && r.base_url === rs.base_url);
    const matches = rs.models.filter(m => m.id === model.id);
    const owner = owners[0];
    if (!rs.running || !rs.base_url || owners.length !== 1 || !owner.pid || owner.pid < 1 || !owner.started_at || matches.length !== 1) return null;
    const entries = saved.filter(p => p.name === matches[0].profile);
    if (matches[0].profile && entries.length !== 1) return null;
    return JSON.stringify([rs.base_url, rs.key, owner.pid, owner.started_at, matches[0], entries]);
  }
  const expected = identity(status, runs, profiles);
  if (!expected || !["loaded", "sleeping", "unloaded"].includes(model.state)) return null;
  return async () => {
    const [rs, active, saved] = await Promise.all([api.routerStatus(), api.engineRuns(), api.profilesList()]);
    if (expected !== identity(rs, active, saved)) throw new Error(t("The router, model or profile changed. Review it in Engines."));
    return model.state === "loaded" ? api.routerUnload(model.id) : api.routerLoad(model.id);
  };
}
