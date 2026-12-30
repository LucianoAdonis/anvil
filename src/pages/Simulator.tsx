// Speed simulator: a product-comparison table of expected decode and prefill speed, engines across
// the top and machines down the side (Macs M1 to M5, common PC builds, CPU only, shared memory),
// with This PC on top. Measured cells link their source; estimates are ranges and say so.
// Below it: quality by quantization, and what a speed feels like. docs/SIMULATOR.md.
import { fromData } from "../lib/fromData";
import { Fragment, useEffect, useMemo, useState } from "react";
import { api, type BenchResult, type HardwareInfo } from "../lib/api";
import {
  SIM, fmtRange, matchThisPc, parseFeelIntent, simCell, simRows, sizeAt, withYourRun, yourRuns,
  type Budget, type Platform, type SimCell, type SimEngine, type SpeedValue, type ThisPc, type YourRun,
} from "../lib/simulator";
import { INTENT_EVENT, takeIntent } from "../lib/intents";
import { ForNewcomers, useExperience } from "../lib/experience";
import { Badge, Card, PageHeader, Section } from "../components/ui";
import { HelpTip } from "../components/help/HelpTip";
import { SpeedFeel } from "../components/simulator/SpeedFeel";
import { WorkloadPlanner } from "../components/simulator/WorkloadPlanner";
import { QuantLadder } from "../components/simulator/QuantLadder";
import { msg, rich, t } from "../lib/i18n";

type PlatformFilter = "all" | Platform;
type BudgetFilter = "all" | Budget;

const PLATFORMS: { id: PlatformFilter; label: string }[] = [
  { id: "all", label: msg("All") },
  { id: "mac", label: "Mac" },
  { id: "pc", label: msg("PC with a GPU") },
  { id: "shared", label: msg("Shared memory PC") },
  { id: "cpu", label: msg("CPU only") },
];

const BUDGETS: { id: BudgetFilter; label: string }[] = [
  { id: "all", label: msg("Any budget") },
  { id: "entry", label: msg("Entry") },
  { id: "mid", label: msg("Mid-range") },
  { id: "high", label: msg("High end") },
  { id: "workstation", label: msg("Workstation") },
];

const MEMORY = [0, 16, 24, 32, 48, 64, 128];

const GROUPS: { id: Platform; label: string }[] = [
  { id: "mac", label: msg("Mac (unified memory)") },
  { id: "pc", label: msg("PC builds by GPU") },
  { id: "shared", label: msg("Shared memory PCs") },
  { id: "cpu", label: msg("CPU only") },
];

const KIND_LABEL: Record<SpeedValue["kind"], string> = {
  measured: msg("Measured"),
  reported: msg("Reported"),
  estimate: msg("Estimate"),
  yours: msg("Your run"),
};

function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function Tag({ v }: { v: SpeedValue }) {
  const title = [v.test, v.note].filter(Boolean).join(". ");
  if ((v.kind === "measured" || v.kind === "reported") && v.source) {
    const label = `${t(KIND_LABEL[v.kind])}: ${sourceHost(v.source)}`;
    return v.source.startsWith("https://") ? (
      <a className={`sim-tag ${v.kind}`} href={v.source} target="_blank" rel="noreferrer" title={title || label} aria-label={label}>
        {t(KIND_LABEL[v.kind])}
      </a>
    ) : (
      <span className={`sim-tag ${v.kind}`} title={`${v.source}${title ? `. ${title}` : ""}`}>{t(KIND_LABEL[v.kind])}</span>
    );
  }
  return <span className={`sim-tag ${v.kind}`} title={title || undefined}>{t(KIND_LABEL[v.kind])}</span>;
}

/** An estimate reads as a range; when both ends round to one figure it says "about". */
function speedText(v: SpeedValue): string {
  const text = fmtRange(v);
  return v.kind === "estimate" && !text.includes(" to ") ? `about ${text}` : text;
}

function Cell({ c }: { c: SimCell }) {
  if (c.state === "not_applicable") return <td className="sim-cell na" title={c.note}><span className="subtle small">n/a</span></td>;
  if (c.state === "no_data") return <td className="sim-cell na" title={c.note}><span className="subtle small">{t("No data")}</span></td>;
  if (c.state === "no_fit" || !c.decode) return <td className="sim-cell na" title={c.note}><span className="subtle small">{t("Won't fit")}</span></td>;
  const marker = c.status === "raised" ? "†" : c.status === "offload" ? "*" : "";
  const markerTitle = c.status === "raised"
    ? t("Needs the raised macOS GPU memory limit")
    : c.status === "offload" ? t("About {cpuShare}% of the model runs from system RAM", { cpuShare: Math.round(c.cpuShare * 100) }) : undefined;
  return (
    <td className="sim-cell" title={c.note || undefined}>
      <div className="sim-decode num">
        {speedText(c.decode)}
        {marker && <sup title={markerTitle} aria-label={markerTitle}>{marker}</sup>}
      </div>
      <div className="sim-prefill small muted num">
        {c.prefill ? <>{t("read {prefill}", { prefill: speedText(c.prefill) })}{c.prefill.kind !== c.decode.kind && <span className="subtle"> ({c.prefill.kind === "estimate" ? t("est.") : t(KIND_LABEL[c.prefill.kind]).toLowerCase()})</span>}</> : t("read n/a")}
      </div>
      {c.decode.kind !== "estimate" && <Tag v={c.decode} />}
      {c.runSetup && <div className="sim-run-settings small muted">{c.runSetup}</div>}
    </td>
  );
}

function MachineHead({ name, detail, note }: { name: string; detail: string; note?: string }) {
  return (
    <th scope="row" className="sim-machine">
      <div className="sim-machine-name">
        {name}
        {note && <HelpTip title={name} always>{note}</HelpTip>}
      </div>
      <div className="small subtle">{detail}</div>
    </th>
  );
}

export default function Simulator() {
  const [modelId, setModelId] = useState("a3b");
  const model = SIM.models.find((m) => m.id === modelId) ?? SIM.models[0];
  const [quant, setQuant] = useState(model.quant);
  const [platform, setPlatform] = useState<PlatformFilter>("all");
  const [budget, setBudget] = useState<BudgetFilter>("all");
  const [minMem, setMinMem] = useState(0);
  const [onlyRuns, setOnlyRuns] = useState(true);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [hw, setHw] = useState<HardwareInfo | null>(null);
  const [results, setResults] = useState<BenchResult[]>([]);
  const [hwError, setHwError] = useState(false);
  const { showGuidance } = useExperience();
  const [feel, setFeel] = useState<{ decode: number; prefill: number | null } | null>(null);

  useEffect(() => {
    let live = true;
    api.hardware().then((h) => { if (live) setHw(h); }).catch(() => { if (live) setHwError(true); });
    api.resultsList().then((r) => { if (live) setResults(r); }).catch(() => { /* The catalog is usable without local results. */ });
    return () => { live = false; };
  }, []);

  // From a benchmark result: open the speed guide with its numbers.
  useEffect(() => {
    const apply = () => {
      const f = parseFeelIntent(takeIntent("simulator"));
      if (!f) return;
      setFeel(f);
      window.setTimeout(() => document.getElementById("speed-feel")?.scrollIntoView?.({ block: "start" }), 0);
    };
    apply();
    window.addEventListener(INTENT_EVENT, apply);
    return () => window.removeEventListener(INTENT_EVENT, apply);
  }, []);

  const pickModel = (id: string) => {
    const m = SIM.models.find((x) => x.id === id);
    if (!m) return;
    setModelId(id);
    setQuant(m.quants.includes(quant) ? quant : m.quant);
  };

  const thisPc: ThisPc | null = useMemo(() => (hw ? matchThisPc(hw) : null), [hw]);
  const runs: YourRun[] = useMemo(() => yourRuns(results, hw, quant), [results, hw, quant]);

  const matching = useMemo(() => SIM.machines.filter((m) => {
    if (platform !== "all" && m.platform !== platform) return false;
    if (budget !== "all" && m.budget !== budget) return false;
    if (minMem && (m.kind === "cpu" ? m.ram_gb : m.mem_gb) < minMem) return false;
    return true;
  }), [platform, budget, minMem]);
  // A machine runs the model when any engine has a speed for it, measured or estimated.
  const fitting = useMemo(() => matching.filter((m) => SIM.engines.some((e) => simCell(m, model, quant, e).state === "ok")), [matching, model, quant]);
  const rows = onlyRuns ? fitting : matching;
  const tooSmall = matching.length - fitting.length;

  // Engines with nothing to say about any visible row (MLX on a PC-only view, vLLM without a
  // measurement of this model) drop out on their own.
  const visibleMachines = [...rows, ...(thisPc?.machine ? [thisPc.machine] : [])];
  const silent = new Set(SIM.engines.filter((e) => !runs.some((r) => r.model === model.id && r.engine === e.id)
    && visibleMachines.every((m) => ["not_applicable", "no_data"].includes(simCell(m, model, quant, e, SIM, m.id === "this-pc" ? thisPc?.baseId ?? m.id : m.id).state))).map((e) => e.id));
  const engines: SimEngine[] = SIM.engines.filter((e) => !hidden.has(e.id) && !silent.has(e.id));

  const tableRows = simRows(rows, model, quant, engines);
  const narrowed = [minMem > 0, budget !== "all", hidden.size > 0].filter(Boolean).length;

  const jump = (id: string) => document.getElementById(id)?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  const size = sizeAt(model, quant);
  const q = SIM.quants.find((x) => x.id === quant);
  const toggleEngine = (id: string) => setHidden((h) => {
    const n = new Set(h);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const thisPcCells = (e: SimEngine): SimCell => {
    const run = runs.find((r) => r.model === model.id && r.engine === e.id);
    if (thisPc?.machine) {
      const cell = simCell(thisPc.machine, model, quant, e, SIM, thisPc.baseId ?? "this-pc");
      return withYourRun(cell, run);
    }
    const empty: SimCell = { engine: e.id, state: "no_data", status: "no_fit", decode: null, prefill: null, cpuShare: 0, note: thisPc?.reason ?? "" };
    return withYourRun(empty, run);
  };

  const pcCells = thisPc ? engines.map(thisPcCells) : [];
  const kinds = new Set([...tableRows.flatMap((r) => r.cells), ...pcCells].map((c) => c.decode?.kind));
  const statuses = new Set([...tableRows.flatMap((r) => r.cells), ...pcCells].filter((c) => c.state === "ok").map((c) => c.status));

  return (
    <div className="page">
      <PageHeader
        title={t("Speed simulator")}
        description={showGuidance ? t("What a model should run at on different Macs and PC builds, engine by engine.") : undefined}
      />

      <section className="filter-bar sim-options" aria-label={t("Simulator options")}>
        <div className="sim-options-row">
          <label className="inline">
            {t("Model")}
            <select aria-label={t("Model")} value={model.id} onChange={(e) => pickModel(e.target.value)}>
              {SIM.models.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.examples})</option>)}
            </select>
          </label>
          <label className="inline">
            {t("Quant")}
            <select aria-label={t("Quant")} value={quant} onChange={(e) => setQuant(e.target.value)} disabled={model.quants.length === 1}>
              {model.quants.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <HelpTip term="quantization" />
          </label>
          <div className="sim-plan"><WorkloadPlanner model={model} quant={quant} rows={rows} engines={engines} thisPc={thisPc} onQuant={setQuant} /></div>
        </div>
        <ul className="sim-facts small" aria-label={t("About this model")}>
          <li>{rich("{gb} file", { gb: <strong className="num">{size.gb.toFixed(1)} GB</strong> })}</li>
          <li>{rich("about {gb} with an 8K context", { gb: <strong className="num">{Math.round(size.gb + model.kv_gb)} GB</strong> })}</li>
          {model.moe && <li>{rich("{b} active of {total_b}B", { b: <strong className="num">{model.active_b}B</strong>, total_b: model.total_b })}{" "}<HelpTip term="moe" /></li>}
          {q && <li><Badge tone={q.tone} dot>{fromData(q.label)}</Badge></li>}
          <li><button type="button" className="link-button small" onClick={() => jump("quant-quality")}>{t("Compare quants")}</button></li>
        </ul>
        <div className="sim-options-row sim-machines">
          <label className="inline">
            {t("Machines")}
            <select aria-label={t("Platform")} value={platform} onChange={(e) => setPlatform(e.target.value as PlatformFilter)}>
              {PLATFORMS.map((p) => <option key={p.id} value={p.id}>{t(p.label)}</option>)}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={onlyRuns} onChange={(e) => setOnlyRuns(e.target.checked)} />
            <span>{t("Only where it runs")}{onlyRuns && tooSmall > 0 && <span className="subtle">{" "}{t("({tooSmall} hidden)", { tooSmall })}</span>}</span>
          </label>
          <details className="sim-more">
            <summary>{narrowed > 0 ? t("More filters ({narrowed} on)", { narrowed }) : t("More filters")}</summary>
            <div className="sim-options-row">
              <label className="inline">
                {t("Memory")}
                <select aria-label={t("Memory at least")} value={minMem} onChange={(e) => setMinMem(Number(e.target.value))}>
                  {MEMORY.map((m) => <option key={m} value={m}>{m ? t("{m} GB or more", { m }) : t("Any memory")}</option>)}
                </select>
              </label>
              <label className="inline">
                {t("Budget")}
                <select aria-label={t("Budget")} value={budget} onChange={(e) => setBudget(e.target.value as BudgetFilter)}>
                  {BUDGETS.map((b) => <option key={b.id} value={b.id}>{t(b.label)}</option>)}
                </select>
              </label>
              <div className="sim-engine-toggles" role="group" aria-label={t("Engine columns")}>
                {SIM.engines.map((e) => (
                  <label key={e.id} className="check small">
                    <input type="checkbox" checked={!hidden.has(e.id)} onChange={() => toggleEngine(e.id)} />
                    <span>{e.label}{silent.has(e.id) && <span className="subtle">{" "}{t("(no speeds here)")}</span>}</span>
                  </label>
                ))}
              </div>
            </div>
          </details>
        </div>
      </section>

      <ul className="sim-legend small" aria-label={t("Legend")}>
        <li>{t("Tokens per second: writing on top, reading the prompt below. A range is an estimate.")}</li>
        {kinds.has("measured") && <li>{rich("{measured} links its source", { measured: <span className="sim-tag measured">{t("Measured")}</span> })}</li>}
        {kinds.has("reported") && <li>{rich("{reported} by one user", { reported: <span className="sim-tag reported">{t("Reported")}</span> })}</li>}
        {kinds.has("yours") && <li>{rich("{your} a short chat on this PC", { your: <span className="sim-tag yours">{t("Your run")}</span> })}</li>}
        {statuses.has("raised") && <li><sup>{"†"}</sup>{" "}{t("needs the raised macOS GPU limit")}</li>}
        {statuses.has("offload") && <li><sup>*</sup>{" "}{t("partly in system RAM")}</li>}
        {showGuidance && <li><button type="button" className="link-button small" onClick={() => jump("speed-feel")}>{t("What does tok/s feel like?")}</button></li>}
      </ul>

      <div className="table-wrap sim-table-wrap">
        <table className="sim-table">
          <thead>
            <tr>
              <th scope="col">{t("Machine")}</th>
              {engines.map((e) => (
                <th key={e.id} scope="col" className="sim-engine" title={fromData(e.basis)}>{e.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="sim-group"><th colSpan={engines.length + 1} scope="colgroup">{t("This PC")}</th></tr>
            {!hw && !hwError && (
              <tr><td colSpan={engines.length + 1} className="small muted">{t("Reading this PC's hardware...")}</td></tr>
            )}
            {hwError && (
              <tr><td colSpan={engines.length + 1} className="small muted">{t("Could not read this PC's hardware.")}</td></tr>
            )}
            {thisPc && (
              <tr className="sim-this-pc">
                {thisPc.machine ? (
                  <MachineHead name={thisPc.machine.name} detail={thisPc.reason} note={fromData(thisPc.machine.note)} />
                ) : (
                  <th scope="row" className="sim-machine"><div className="sim-machine-name">{t("This PC: {label}", { label: thisPc.label })}</div><div className="small subtle">{thisPc.reason}</div></th>
                )}
                {pcCells.map((c) => <Cell key={c.engine} c={c} />)}
              </tr>
            )}
            {GROUPS.map((g) => {
              const inGroup = tableRows.filter((r) => r.machines[0].platform === g.id);
              if (inGroup.length === 0) return null;
              return (
                <Fragment key={g.id}>
                  <tr className="sim-group"><th colSpan={engines.length + 1} scope="colgroup">{t(g.label)}</th></tr>
                  {inGroup.map((r) => {
                    const m = r.machines[0];
                    const match = r.machines.some((x) => x.id === thisPc?.baseId);
                    const meta = [match ? t("Like this PC") : null, m.bw_gbs ? `${m.bw_gbs} GB/s` : null, t(BUDGETS.find((x) => x.id === m.budget)?.label ?? "")].filter(Boolean).join(" · ");
                    return (
                      <tr key={r.id} className={match ? "sim-match" : undefined}>
                        <MachineHead name={r.name} detail={meta} note={fromData(m.note)} />
                        {r.cells.map((c) => <Cell key={c.engine} c={c} />)}
                      </tr>
                    );
                  })}
                </Fragment>
              );
            })}
            {rows.length === 0 && (
              <tr><td colSpan={engines.length + 1} className="small muted">{matching.length > 0 ? t("None of these machines has room for {name} at {quant}. Try a smaller quant.", { name: model.name, quant }) : t("No machine matches these filters.")}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <p className="small muted sim-caveat">
        {t("{label} Speeds assume one request and about an 8K context; longer contexts are slower.", { label: fromData(SIM.label) })}
      </p>

      <div className="stack-lg" style={{ marginTop: 24 }}>
        <div id="quant-quality" className="sim-anchor">
          <Section title={t("Quality by quantization")} hint={t("Typical values from public tests, not this model's score")}>
            <QuantLadder model={model} quant={quant} onPick={setQuant} />
          </Section>
        </div>

        <ForNewcomers>
          <div id="speed-feel" className="sim-anchor">
            <Section title={t("What does tok/s feel like?")} hint={t("Move the sliders, or open it from a benchmark result")}>
              <Card>
                <SpeedFeel decode={feel?.decode ?? 30} prefill={feel?.prefill ?? 1000} />
              </Card>
            </Section>
          </div>
        </ForNewcomers>

        <Section title={t("How the estimate works")}>
          <details className="sim-method small">
            <summary>{t("Method, error and engine factors")}</summary>
            <p>{fromData(SIM.method.summary)}</p>
            <p>
              {t("Anchors are the llama.cpp scoreboards (Llama 2 7B Q4_0, the same command on every machine). Checked against independent runs, the decode estimate lands within about 10% at the median and within 30% for most machines; the prefill estimate is rougher (about 35%). M1 Max reads 30 to 45% below it, and shared-memory PCs run mixture-of-experts models faster than it. Long context slows decode: one RTX 5090 went from 186 tok/s at 4K to 49 at 131K.")}
            </p>
            <p>{t("Engine columns multiply llama.cpp by a factor from two or three same-machine comparisons each, so they carry the widest ranges.")}</p>
            <dl>
              {SIM.engines.map((e) => <div key={e.id}><dt>{e.label}</dt><dd>{fromData(e.basis)}</dd></div>)}
            </dl>
            <p className="subtle">{t("Data from {updated}; method and sources in docs/SIMULATOR.md.", { updated: SIM.updated })}</p>
          </details>
        </Section>
      </div>
    </div>
  );
}
