// Probe evidence is read locally. Only the explicit Probe button can send a workload.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, benchApi, ENGINE_NAMES, type CapabilityReport, type ProbeRequest } from "../../lib/api";
import { tps } from "../../lib/format";
import { Badge, Button, CardHeader, Icon, Notice, TableWrap } from "../ui";
import ProbeReview, { measured } from "./ProbeReview";
import { changes, evidence, flagged, previousRecord, probeLocation, probeTarget, publicModel, safeTag, sameTarget, target, type ProbeEvidence } from "./capabilityView";
import "./probe.css";
import { msg, t } from "../../lib/i18n";

interface Props {
  probe: ProbeRequest | null;
  running: boolean;
  onStart: (job: number) => void;
  refreshKey: number;
}

function Target({ probe, last, current }: { probe: ProbeRequest; last?: CapabilityReport; current: boolean }) {
  const destination = target(probe);
  if (!destination) return <span>{t("This address or model is unsuitable for a probe.")}</span>;
  const notes = last && changes(last, probe);
  return (
    <>
      <strong>{ENGINE_NAMES[probe.engine]} · {publicModel(probe.model)}</strong> · {destination.origin}
      <div>{t("Build {engine_version}", { engine_version: safeTag(probe.engine_version) ?? t("unknown") })}{" · "}{t("context {context_length}", { context_length: probe.context_length ?? t("unknown") })}{" · "}{t("quantization {quantization}", { quantization: safeTag(probe.quantization) ?? t("unknown") })}</div>
      {!current ? <div>{t("Waiting for current probe history.")}</div> : last ? (
        <div>{t("Last local match")}{" · "}{measured(last)}{" · "}{notes?.length ? notes.join(" · ") : t("Build, context and quantization match")}</div>
      ) : (
        <div>{destination.endpoint ? t("No confirmed local match by model ID, engine and port.") : t("The saved address class cannot verify this server.")}</div>
      )}
    </>
  );
}

function Gain({ data }: { data: ProbeEvidence }) {
  return data.gain ? (
    <>
      {data.gain.toFixed(2)}x {data.version === 1 && <span className="muted">{t("legacy")}</span>}
      <div className="small muted">{t("{single_tps} to {four_tps} tok/s", { single_tps: tps(data.single_tps), four_tps: tps(data.four_tps) })}</div>
    </>
  ) : <span className="small muted">{data.unavailable}</span>;
}

const filters = [msg("All probes"), msg("Selected target"), msg("Needs review"), msg("JSON issues"), msg("Thinking issues"), msg("Gain unavailable"), msg("Legacy")] as const;
type Filter = (typeof filters)[number];

export default function CapabilityTable({ probe, running, onStart, refreshKey }: Props) {
  const [rows, setRows] = useState<CapabilityReport[]>([]);
  const [readState, setReadState] = useState<"loading" | "error" | "ready">("loading");
  const [retry, setRetry] = useState(0);
  const [startFailed, setStartFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [filter, setFilter] = useState<Filter>("All probes");
  const [limit, setLimit] = useState(8);
  const [selected, setSelected] = useState<CapabilityReport | null>(null);
  const destination = target(probe);

  useEffect(() => {
    let current = true;
    setReadState("loading");
    setSelected(null);
    benchApi.capabilitiesList().then((reports) => {
      if (!current) return;
      setRows([...reports].sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0)));
      setReadState("ready");
    }).catch(() => { if (current) setReadState("error"); });
    return () => { current = false; };
  }, [refreshKey, retry]);

  const selectionLifetime = useRef<AbortSignal | null>(null);
  const selection = JSON.stringify(probe);
  useLayoutEffect(() => {
    const controller = new AbortController();
    selectionLifetime.current = controller.signal;
    setStartFailed(false);
    return () => controller.abort();
  }, [selection, running]);

  async function start() {
    if (!probe || !destination || running || pending) return;
    if (!destination.local && !window.confirm(t("Send 13 built-in probe requests for {model} to {origin}? A saved server key may be used and remote usage may incur charges.", { model: publicModel(probe.model), origin: destination.origin }))) return;
    setStartFailed(false);
    setPending(true);
    const signal = selectionLifetime.current;
    try {
      const fresh = probeTarget(await api.enginesDetect(), probe.base_url, probe.model);
      if (!signal || signal.aborted) return;
      if (!fresh || fresh.engine !== probe.engine || fresh.engine_version !== probe.engine_version ||
          fresh.context_length !== probe.context_length || fresh.quantization !== probe.quantization) {
        setStartFailed(true);
        return;
      }
      onStart(await benchApi.capabilityProbe(probe));
    } catch {
      if (!signal?.aborted) setStartFailed(true);
    } finally { setPending(false); }
  }

  const reports = useMemo(() => rows.map((r) => ({ row: r, data: evidence(r) })), [rows]);
  const filtered = reports.filter(({ row, data }) => {
    switch (filter) {
      case "Selected target": return sameTarget(row, probe);
      case "Needs review": return flagged(data);
      case "JSON issues": return data.schema_fits !== 3 || (data.version === 2 && data.attempts.some((a) => a.correct_items !== 3));
      case "Thinking issues": return data.thinking_verdict !== "honoured";
      case "Gain unavailable": return !data.gain;
      case "Legacy": return data.version === 1;
      default: return true;
    }
  });
  const last = readState === "ready" ? rows.find((r) => sameTarget(r, probe) &&
    (r.schema_version === "anvil-capability/2" || r.schema_version === "anvil-capability/1") &&
    Number.isFinite(Date.parse(r.created_at))) : undefined;

  return (
    <section className="card capabilities" aria-label={t("Engine capabilities")}>
      <CardHeader
        title={t("Engine capabilities (measured)")}
        icon={<span className="stat-icon"><Icon name="gauge" size={15} /></span>}
        actions={<Button size="sm" icon="activity" onClick={() => void start()} loading={pending} disabled={!destination || running}>{t("Probe the selected engine")}</Button>}
      />
      <div className="probe-context small">
        {probe ? <Target probe={probe} last={last} current={readState === "ready"} /> : <span>{t("Choose a uniquely identified loaded model on a running engine to probe it.")}</span>}
        <p className="muted">{t("Sends 13 built-in requests with thinking off. Three check a JSON catalogue, then two rounds each send one and four requests at once. Server slots are unknown. Each new report is saved locally.")}</p>
        {destination && !destination.local && <Notice tone="warn">{t("This target is outside loopback. Probing requires confirmation and can use a saved key.")}</Notice>}
      </div>
      {startFailed && <Notice tone="error">{t("Probe could not start. Refresh the selected model and server settings and check for active jobs.")}</Notice>}
      {readState === "error" && <Notice tone="warn">
        {rows.length > 0 ? `${t("Could not read probe history. Earlier reports are still shown.")} ` : `${t("Could not read probe history.")} `}
        <Button size="sm" onClick={() => setRetry(retry + 1)}>{t("Retry history")}</Button>
      </Notice>}
      {readState === "loading" && <p className="small muted">{t("Reading probe history…")}</p>}
      {readState === "ready" && !rows.length && <p className="small subtle">{t("No engine probed yet.")}</p>}
      {rows.length > 0 && (
        <>
          <div className="probe-actions small">
            <select aria-label={t("Filter probes")} value={filter} onChange={(e) => { setFilter(e.target.value as Filter); setLimit(8); setSelected(null); }}>
              {filters.map((name) => <option key={name} value={name}>{t(name)}</option>)}
            </select>
            <span className="muted">{t("{n} of {n2} reports", { n: filtered.length, n2: rows.length })}{" · "}{t("newest first")}</span>
            <span className="muted">{t("Legacy ratios lack per-load evidence.")}</span>
          </div>
          {!filtered.length ? <p className="small muted">{t("No reports match this filter.")}</p> : (
            <TableWrap>
              <table aria-label={t("Capability history")}>
                <thead>
                  <tr><th>{t("Engine")}</th><th>{t("Model")}</th><th>{t("JSON schema")}</th><th>{t("Parallel gain (4 vs 1)")}</th><th>{t("Thinking off")}</th><th>{t("Measured")}</th><th>{t("Evidence")}</th></tr>
                </thead>
                <tbody>
                  {filtered.slice(0, limit).map(({ row: r, data }, index) => {
                    const shown = selected === r;
                    const held = data.schema_fits === 3;
                    const label = data.schema_fits == null ? t("unconfirmed") : data.version === 1 ? (held ? t("enforced") : t("not enforced")) :
                      held ? t("all fit") : t("check replies");
                    return (
                      <Fragment key={index}>
                        <tr>
                          <td>{r.engine ? ENGINE_NAMES[r.engine] : t("unknown")} {safeTag(r.engine_version)}
                            <div className="small muted">{probeLocation(r.endpoint)}{data.version === 1 ? ` · ${t("Legacy")}` : ""}</div></td>
                          <td className="mono probe-model">{publicModel(r.model)}</td>
                          <td>
                            <Badge tone={held ? "ok" : "warn"} dot>{label}</Badge>
                            <div className="small muted">{t("{schema_fits}/3 fit", { schema_fits: data.schema_fits ?? "?" })}</div>
                            {data.attempts.some((a) => a.correct_items != null && a.correct_items < 3) && <span>{t("Fact mismatch")}</span>}
                          </td>
                          <td><Gain data={data} /></td>
                          <td><Badge tone={data.thinking_verdict === "honoured" ? "ok" : "warn"} dot>{t(data.thinking_verdict)}</Badge></td>
                          <td className="num subtle">{measured(r)}</td>
                          <td>
                            <Button size="sm" aria-expanded={shown} onClick={() => setSelected(shown ? null : r)}>{shown ? t("Close") : t("Review probe")}</Button>
                          </td>
                        </tr>
                        {shown && <tr><td colSpan={7}><ProbeReview report={r} data={data} previous={previousRecord(r, rows)} /></td></tr>}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          )}
          {filtered.length > limit && <Button size="sm" onClick={() => setLimit(limit + 12)}>{t("Show more probes")}</Button>}
        </>
      )}
    </section>
  );
}
