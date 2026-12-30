import { runnableFile, type BenchResult, type EngineRun, type EngineStatus, type LibraryFile, type Profile, type StartedEngine } from "../../lib/api";
import { isQuickLaunch } from "../../lib/format";
import { modelLabel } from "../../lib/chatView";
import { benchable } from "../bench/startLogic";
import { t } from "../../lib/i18n";

// Only conventional loopback URLs can become a local benchmark shortcut or a Stop control.
// Keep IPv6 distinct. Servers on different interfaces can share a port.
function loopback(url: string | null) {
  if (!url || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+(?:\/v1)?\/?$/.test(url)) return null;
  try {
    const u = new URL(url);
    if (!u.port) return null;
    return { key: u.origin.replace("://localhost:", "://127.0.0.1:"), port: u.port };
  } catch { return null; }
}

export function sameLocal(a: string | null, b: string | null) {
  const key = loopback(a)?.key;
  return !!key && key === loopback(b)?.key;
}

export function cleanServer(value: string | null) {
  try {
    const u = new URL(value || "");
    if (u.protocol === "http:" || u.protocol === "https:") return u.origin;
  } catch { /* Never fall back to the raw string. */ }
  return t("Address unavailable");
}

export function liveServer(kind: string, base: string | null, detected: EngineStatus[] | null) {
  const found = (detected ?? []).filter((e) => e.running && sameLocal(e.base_url, base));
  return found.length === 1 && found[0].kind === kind ? found[0] : null;
}

/** A recorded endpoint class preserves the port but not which loopback interface answered. */
export function ambiguousPort(server: EngineStatus, detected: EngineStatus[] | null) {
  const port = loopback(server.base_url)?.port;
  return !port || (detected ?? []).filter((s) => s.running && s.kind === server.kind &&
    loopback(s.base_url)?.port === port).length !== 1;
}

export function currentTarget(kind: string, base: string | null, model: string, detected: EngineStatus[] | null) {
  const server = liveServer(kind, base, detected);
  const choices = server?.models.filter((m) => m.id === model);
  return model && choices?.length === 1 && choices[0].loaded && benchable(choices[0]) ? server : null;
}

export function activeRun(server: EngineStatus, started: StartedEngine[], runs: EngineRun[] | null) {
  const matches = started.filter((s) => sameLocal(s.base_url, server.base_url));
  if (matches.length !== 1) return null;
  const owner = matches[0];
  if (!owner.profile || owner.reused || owner.engine !== server.kind || started.filter((s) => s.profile === owner.profile).length !== 1) return null;
  const live = (runs ?? []).filter((r) => ["running", "starting", "external"].includes(r.state) &&
    (sameLocal(r.base_url, server.base_url) || r.key === owner.profile));
  const run = live[0];
  return live.length === 1 && run.state === "running" && run.engine === server.kind && run.key === owner.profile &&
    run.pid === owner.pid && sameLocal(run.base_url, owner.base_url) ? owner : null;
}

// Follow the stored result ID rules in bench::runner. Keep a repository ID intact.
function publicId(id: string) {
  if (!id.includes("\\") && !id.startsWith("/") && !id.includes(":/") && !/\.gguf$/i.test(id)) return id;
  return (id.split(/[\\/]/).pop() ?? "").replace(/-\d+-of-\d+(?=\.gguf$)/i, "");
}

export function modelText(id: string) {
  const clean = id.split(/[?#]/)[0];
  return modelLabel(clean) || t("Unnamed model");
}

function thinking(value?: string) {
  return value === "on" || value === "off" || value === "default" || value === "mixed" ? value : "unknown";
}

// The summaries command drops request bodies and engine_state. Store no prompts,
// arbitrary profile fields, command lines, raw errors or scenario notes here.
export function resultSummary(r: BenchResult) {
  const requested = thinking(r.thinking_requested || r.thinking);
  const observed = thinking(r.thinking_observed?.state);
  const measured = r.engine_state?.provenance?.slots === "engine" ? r.engine_state.parallel : null;
  const configured = r.profile?.parallel;
  const slots = measured && measured > 0 ? measured + " reported" :
    typeof configured === "number" && configured > 0 ? configured + " configured" : configured === "auto" ? "auto configured" : "unknown";
  return {
    id: r.id, model: publicId(r.model), engine: r.engine, version: r.engine_version,
    port: (!r.source || r.source === "anvil") ? /^loopback:(\d+)$/.exec(r.endpoint)?.[1] : undefined,
    time: Date.parse(r.created_at), validity: r.validity, suite: modelText(r.suite),
    requested, observed, slots,
    thinkingIssue: !!r.thinking_forced || observed === "mixed" ||
      ((requested === "on" || requested === "off") && (observed === "off" || observed === "on") && observed !== requested),
    errors: r.scenarios.reduce((n, s) => n + s.errors.length, 0),
  };
}
export type SavedRun = ReturnType<typeof resultSummary>;

export function identifiable(server: EngineStatus, id: string) {
  const name = publicId(id);
  return !!name && !isQuickLaunch(name) && server.models.filter((m) => m.loaded && publicId(m.id) === name).length <= 1;
}

export function latestLocal(server: EngineStatus, id: string, rows: SavedRun[]) {
  const port = loopback(server.base_url)?.port;
  const name = publicId(id);
  if (!port || !identifiable(server, id)) return;
  let latest: SavedRun | undefined;
  for (const row of rows) {
    if (row.port === port && row.model === name && row.engine === server.kind && Number.isFinite(row.time) &&
      (!latest || latest.time < row.time)) latest = row;
  }
  return latest;
}

export function profileSummary({ engine, name, model, context, parallel, thinking }: Profile) {
  return { engine, name, model, context, parallel, thinking };
}
export type SavedProfile = ReturnType<typeof profileSummary>;

const scanPath = (path: string) => /^[a-z]:[\\/]|^\\\\/i.test(path) ? path.replace(/\\/g, "/") : path;

export function fileLinks(files: LibraryFile[], profiles: SavedProfile[]) {
  const paths = new Map<string, LibraryFile>();
  for (const file of files) {
    for (const path of [file.path, ...file.also_at ?? []]) paths.set(scanPath(path), file);
  }
  return profiles.filter((p) => ["llamacpp", "koboldcpp", "llamafile"].includes(p.engine) &&
    /[\\/].*\.gguf$/i.test(p.model)).map((profile) => {
    const file = paths.get(scanPath(profile.model));
    const status = !file ? t("Outside scan") : file.mmproj ? t("Projector") : file.extra_shard ? t("Extra part") :
      !runnableFile(file) ? t("Incomplete") : t("Found");
    return { profile, file, status };
  });
}
