import type { CapabilityPhase, CapabilityReport, EngineStatus, ProbeRequest, ThinkingObserved } from "../../lib/api";
import { isQuickLaunch } from "../../lib/format";
import { benchable, isCloudTag } from "./startLogic";
import { msg, t } from "../../lib/i18n";

export const attempts = {
  fits: msg("Schema fit"),
  violates: msg("Schema violation"),
  "not-json": msg("Unreadable JSON"),
  refused: msg("Request failed or refused"),
  wrapped: msg("Text around JSON"),
  truncated: msg("Output limit reached"),
  empty: msg("Empty reply"),
  unknown: msg("Unknown outcome"),
};
export const signals = {
  reasoning_field: msg("Reasoning field"), think_tags: msg("Thinking tags"),
  reasoning_tokens: msg("Reasoning token usage"), hidden_tokens: msg("Possible hidden tokens"),
};

export function safeTag(text?: string | null) {
  return text && /^[a-zA-Z0-9 ._+()-]{1,96}$/.test(text) ? text : null;
}

export function probeLocation(endpoint: string) {
  const port = /^loopback:(\d{1,5})$/.exec(endpoint)?.[1];
  if (port && Number(port) > 0 && Number(port) <= 65535) return t("Local port {port}", { port });
  if (endpoint === "loopback") return t("Local server");
  return /^(lan|remote)(:\d{1,5})?$/.test(endpoint) ? t("Network server") : t("Location unknown");
}

export function publicModel(id: string) {
  const plain = id.split(/[?#]/)[0];
  return /\\|^\/|:\/|\.gguf$/i.test(plain) ?
    (plain.split(/[\\/]/).pop() || "").replace(/-\d+-of-\d+(?=\.gguf$)/i, "") : plain;
}

/** Only a single matching endpoint and a single listed instance can identify a load. */
export function probeTarget(engines: EngineStatus[], url: string, id: string): ProbeRequest | null {
  const matches = engines.filter((e) => e.base_url === url);
  if (!id || matches.length !== 1 || !matches[0].running) return null;
  const engine = matches[0];
  const models = engine.models.filter((m) => m.id === id);
  if (models.length !== 1 || !models[0].loaded || !benchable(models[0])) return null;
  return {
    base_url: url, model: id, api_key: null, engine: engine.kind,
    engine_version: engine.version, context_length: models[0].context_length, quantization: models[0].quantization,
  };
}

export function target(req: ProbeRequest | null) {
  if (!req?.model?.trim() || isCloudTag(req.model) || /:\/\/|[?#]/.test(req.model)) return null;
  try {
    const u = new URL(req.base_url);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return null;
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
    return { local, origin: u.origin, endpoint: local && u.port && /^\/(v1\/?)?$/.test(u.pathname) ? "loopback:" + u.port : null };
  } catch { return null; }
}

export function sameTarget(r: CapabilityReport, req: ProbeRequest | null) {
  return !!req && !isQuickLaunch(req.model) && r.engine === req.engine && r.model === publicModel(req.model) &&
    r.endpoint === target(req)?.endpoint;
}

export function changes(r: CapabilityReport, req: ProbeRequest) {
  const notes: string[] = [];
  const pair = (label: string, then?: string | number | null, now?: string | number | null) => {
    if (!then || !now) notes.push(t("{label} unconfirmed", { label }));
    else if (then !== now) notes.push(t("{label} changed from {then} to {now}", { label, then, now }));
  };
  pair(t("Build"), safeTag(r.engine_version), safeTag(req.engine_version));
  pair(t("Context"), r.evidence?.context_length, req.context_length);
  pair(t("Quantization"), safeTag(r.evidence?.quantization), safeTag(req.quantization));
  return notes;
}

const count = (x: number | null | undefined) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : null;
const rate = (x: number) => Number.isFinite(x) && x > 0 ? x : null;

function thinking(o: ThinkingObserved) {
  const n = count(o.requests);
  const seen = count(o.thinking_requests);
  const state = !n || seen == null || seen > n ? "unknown" : !seen ? "off" : seen === n ? "on" : "mixed";
  const raw = Object.entries(o.signals);
  const valid = n != null && seen != null && seen <= n &&
    raw.every(([key, value]) => Object.prototype.hasOwnProperty.call(signals, key) && count(value) != null && value <= seen) &&
    raw.reduce((sum, [, value]) => sum + value, 0) >= seen && o.state === state;
  return {
    valid, state: valid ? state : "unknown",
    requests: n, with_signals: seen,
    signals: Object.fromEntries((Object.keys(signals) as (keyof typeof signals)[]).map((k) => [k, count(o.signals[k]) ?? 0])),
  };
}

const phase = (p: CapabilityPhase) => ({
  expected: count(p.expected), errors: count(p.errors), empty: count(p.empty), estimated: count(p.estimated),
  min_output: count(p.min_output), max_output: count(p.max_output), thinking: thinking(p.thinking),
});

function reviewPhase(p: ReturnType<typeof phase>, expected: number) {
  if (p.expected !== expected || p.thinking.requests !== expected || p.errors !== 0) return t("Incomplete requests");
  if (p.empty !== 0 || !p.min_output || !p.max_output || p.min_output > p.max_output) return t("Empty or unverified output");
  if (p.estimated !== 0) return t("Estimated token counts");
  if (p.thinking.state !== "on" && p.thinking.state !== "off") return t("Mixed or unknown thinking");
  return null;
}

/** Numeric and closed-category fields only. This is also the clipboard payload. */
export function evidence(r: CapabilityReport) {
  const legacy = r.schema_version === "anvil-capability/1";
  const e = r.schema_version === "anvil-capability/2" && r.evidence;
  const observed = thinking(r.thinking.observed);
  const gains = r.parallel;
  const single = e ? phase(e.single) : null;
  const four = e ? phase(e.four) : null;
  const schemaThinking = e ? thinking(e.schema_thinking) : null;
  const validItems = legacy || (!!e && e.correct_items.length === 3 && r.schema.statuses.every((status, i) => {
    const n = count(e.correct_items[i]);
    return status === "fits" ? n != null && n <= 3 : e.correct_items[i] === null;
  }));
  const details = r.schema.statuses.slice(0, 3).map((item, i) => {
    const status = typeof item === "string" && Object.prototype.hasOwnProperty.call(attempts, item) ? item as keyof typeof attempts : "unknown";
    const facts = e && validItems && status === "fits" ? count(e.correct_items[i]) : null;
    return { status, correct_items: facts != null && facts <= 3 ? facts : null };
  });
  const shape = validItems && !!(legacy || e) && r.schema.attempts === 3 && r.schema.statuses.length === 3 &&
    details.filter((v) => v.status === "fits").length === r.schema.fits &&
    details.every((v) => v.status !== "unknown") && r.schema.enforced === (r.schema.fits === 3);
  const phaseMismatch = single && four && schemaThinking && (
    !observed.valid || !single.thinking.valid || !four.thinking.valid || !schemaThinking.valid ||
    single.expected !== 2 || four.expected !== 8 || schemaThinking.requests == null || schemaThinking.requests > 3 ||
    (single.thinking.requests ?? 0) + (single.errors ?? 0) !== 2 || (four.thinking.requests ?? 0) + (four.errors ?? 0) !== 8 ||
    (single.errors ?? 0) + (four.errors ?? 0) !== gains.errors ||
    Object.keys(signals).some((k) => observed.signals[k] !== single.thinking.signals[k] + four.thinking.signals[k] + schemaThinking.signals[k]) ||
    observed.requests !== (single.thinking.requests ?? 0) + (four.thinking.requests ?? 0) + (schemaThinking.requests ?? 0) ||
    observed.with_signals !== (single.thinking.with_signals ?? 0) + (four.thinking.with_signals ?? 0) + (schemaThinking.with_signals ?? 0));
  const on = observed.state === "on" || observed.state === "mixed";
  const complete = !phaseMismatch && schemaThinking?.requests === 3 && schemaThinking.state === "off" && single?.thinking.state === "off" && four?.thinking.state === "off" && single?.empty === 0 && four?.empty === 0 &&
    single.thinking.requests === 2 && four.thinking.requests === 8 && !gains.errors;
  const thinkingVerdict = (!legacy && !e) || r.thinking.requested !== "off" || observed.state === "unknown" || phaseMismatch ? "unconfirmed" :
    on ? msg("ignored") : (legacy || complete) && r.thinking.honoured ? msg("honoured") : msg("unconfirmed");
  const ratio = rate(gains.single_tps) && rate(gains.four_tps) ? gains.four_tps / gains.single_tps : null;
  const reason = gains.errors !== 0 ? t("Request errors") : r.thinking.requested !== "off" ? t("Unknown thinking request") :
    single && four ? (reviewPhase(single, 2) ?? reviewPhase(four, 8) ??
      (phaseMismatch ? t("Conflicting request counts") : single.thinking.state !== four.thinking.state ? t("Thinking differs by load") : null)) :
      legacy ? (observed.state === "mixed" || observed.state === "unknown" ? t("Mixed or unknown thinking") : null) : t("Missing phase evidence");
  const unavailable = reason ?? (!ratio || !Number.isFinite(ratio) || !rate(gains.gain) || Math.abs(ratio - gains.gain) > 0.005 ? t("Unverified rates") : null);
  return {
    version: legacy ? 1 : e ? 2 : null, attempts: details, schema_fits: shape ? r.schema.fits : null,
    requested: r.thinking.requested === "off" ? "off" : "unknown",
    observed, thinking_verdict: thinkingVerdict, schema_thinking: schemaThinking,
    single, four, parallel_errors: count(gains.errors),
    single_tps: rate(gains.single_tps), four_tps: rate(gains.four_tps),
    gain: unavailable ? null : gains.gain, unavailable,
  };
}
export type ProbeEvidence = ReturnType<typeof evidence>;

export function flagged(e: ProbeEvidence) {
  return e.schema_fits !== 3 || e.thinking_verdict !== "honoured" || !!e.unavailable ||
    (e.version === 2 && e.attempts.some((item) => item.correct_items !== 3));
}

/** Earlier evidence can establish repeatability of the checks, never a speed race. */
export function previousRecord(now: CapabilityReport, history: CapabilityReport[]) {
  const e = now.evidence;
  if (now.schema_version !== "anvil-capability/2" || !e?.context_length || !safeTag(e.quantization) ||
    !safeTag(now.engine_version) || !now.engine || !/^loopback:\d+$/.test(now.endpoint) || isQuickLaunch(now.model)) return;
  return history.find((r) => r.schema_version === now.schema_version && Date.parse(r.created_at) < Date.parse(now.created_at) &&
    r.model === now.model && r.endpoint === now.endpoint && r.engine === now.engine && r.engine_version === now.engine_version &&
    r.evidence?.context_length === e.context_length && r.evidence?.quantization === e.quantization &&
    r.thinking.requested === "off" && now.thinking.requested === "off");
}
