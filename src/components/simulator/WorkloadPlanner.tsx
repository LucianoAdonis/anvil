import { useEffect, useMemo, useRef, useState } from "react";
import { api, type SimWorkload, type WorkloadPlan } from "../../lib/api";
import {
  SIM, estimateDecode, fmtRange, simCell, type SimEngine, type SimMachine, type SimModel,
  type SpeedValue, type ThisPc,
} from "../../lib/simulator";
import { Button, Drawer, Notice, Select, TextInput } from "../ui";
import { PlanSummary } from "./PlanSummary";
import { PlanTables } from "./PlanTables";
import "./workload.css";
import { msg, t } from "../../lib/i18n";

type Props = {
  model: SimModel;
  quant: string;
  rows: SimMachine[];
  engines: SimEngine[];
  thisPc: ThisPc | null;
  onQuant: (q: string) => void;
};

const fields = [
  ["prompt", msg("New input"), 1, 8192],
  ["prefix", msg("Shared prefix"), 0, 8192],
  ["thinking", msg("Hidden thinking"), 0, 8192],
  ["answer", msg("Visible reply"), 1, 8192],
  ["turns", msg("Requests"), 1, 10000],
  ["deadline_s", msg("First reply target (s)"), 0.01, 86400],
] as const;
type FieldName = typeof fields[number][0];
const initial = { prompt: "512", prefix: "0", thinking: "0", answer: "256", turns: "1", deadline_s: "10" };

function invalid(draft: Record<FieldName, string>) {
  return fields.find(([key, , min, max]) => {
    const value = Number(draft[key]);
    return !draft[key] || !Number.isFinite(value) || value < min || value > max || (key !== "deadline_s" && !Number.isInteger(value));
  });
}

function setup(m: SimMachine, engine: SimEngine, model: SimModel, quant: string, pc: ThisPc | null) {
  const id = m.id === "this-pc" ? pc?.baseId ?? m.id : m.id;
  const fit = estimateDecode(m, model, quant);
  const cell = simCell(m, model, quant, engine, SIM, id);
  const { decode, prefill } = cell;
  // Catalog measurements can override the table's fit indicator. The planner
  // always needs room at its assumed context, and never uses local runs.
  if (fit.status === "no_fit" || cell.state !== "ok" || !decode || !prefill) return null;
  const memory = { raised: t("Raised Mac GPU limit"), offload: t("Partial RAM offload"), cpu: t("CPU only"), fits: t("Fits") }[fit.status];
  const rates: SimWorkload["rates"][number] = { decode: [decode.low, decode.high], prefill: [prefill.low, prefill.high] };
  return { machine: m, engine, decode, prefill, rates, memory };
}
export type Setup = NonNullable<ReturnType<typeof setup>>;

function Rate({ label, value }: { label: string; value: SpeedValue }) {
  const source = value.source?.startsWith("https://") ? value.source : null;
  return <span>{label} <strong className="num">{fmtRange(value)}</strong> tok/s · {source
    ? <a href={source} target="_blank" rel="noreferrer" title={value.test}>{value.kind}</a> : value.kind}</span>;
}

type Reply = { request: SimWorkload; plan: WorkloadPlan | null };
export function WorkloadPlanner({ model, quant, rows, engines, thisPc, onQuant }: Props) {
  const controls = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [machineId, setMachineId] = useState("");
  const [engineId, setEngineId] = useState("");
  const [draft, setDraft] = useState(initial);
  const [conversation, setConversation] = useState(false);
  const [reply, setReply] = useState<Reply | null>(null);
  const [retry, setRetry] = useState(0);

  const choices = useMemo(() => {
    if (!open) return [];
    const machines = thisPc?.machine ? [thisPc.machine, ...rows] : rows;
    return machines.flatMap((m) => engines.map((e) => setup(m, e, model, quant, thisPc))).filter((c): c is Setup => !!c);
  }, [open, rows, thisPc, engines, model, quant]);
  const machines = [...new Set(choices.map((c) => c.machine))];
  const machine = machines.find((m) => m.id === machineId) ?? machines[0];
  const active = choices.filter((c) => c.machine === machine);
  const selected = active.find((c) => c.engine.id === engineId) ?? active[0];
  const alternatives = useMemo(() => {
    if (!selected) return [];
    return model.quants.map((q) => setup(selected.machine, selected.engine, model, q, thisPc));
  }, [selected, model, thisPc]);
  const bad = invalid(draft);
  const request = useMemo((): SimWorkload | null => {
    if (bad || !choices.length) return null;
    return {
      prefix: Number(draft.prefix), prompt: Number(draft.prompt), answer: Number(draft.answer),
      thinking: Number(draft.thinking), turns: Number(draft.turns), deadline_s: Number(draft.deadline_s), conversation,
      rates: [...choices.map((c) => c.rates), ...alternatives.flatMap((c) => c ? [c.rates] : [])],
    };
  }, [bad, choices, draft, alternatives, conversation]);

  useEffect(() => {
    if (!request) return;
    let live = true;
    api.workloadPlan(request).then((plan) => {
      if (live) setReply({ request, plan });
    }).catch(() => {
      if (live) setReply({ request, plan: null });
    });
    return () => { live = false; };
  }, [request, retry]);

  const plan = reply?.request === request ? reply?.plan : undefined;
  const update = (key: FieldName, value: string) => setDraft((old) => ({ ...old, [key]: value }));
  const showControls = () => {
    controls.current?.querySelector("select")?.focus();
    controls.current?.scrollIntoView?.({ block: "start" });
  };
  const choose = (c: Setup) => {
    setMachineId(c.machine.id);
    setEngineId(c.engine.id);
    showControls();
  };

  return <>
    <Button size="sm" onClick={() => setOpen(true)}>{t("Plan response time")}</Button>
    {open && <Drawer title={t("Plan response time")} subtitle={`${model.name} · ${quant}`} width={880} onClose={() => setOpen(false)}>
      {!selected ? <Notice>{t("No visible setup has both speeds and room for an 8K context. Show more engines, broaden the hardware filters or try a smaller model.")}</Notice> :
        <div className="workload stack">
          <div className="workload-pair" ref={controls}>
            <Select label={t("Reference machine")} value={selected.machine.id} onChange={(e) => setMachineId(e.target.value)}>
              {machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
            <Select label={t("Reference engine")} value={selected.engine.id} onChange={(e) => setEngineId(e.target.value)}>
              {active.map(({ engine }) => <option key={engine.id} value={engine.id}>{engine.label}</option>)}
            </Select>
          </div>
          <div className="row small">
            <Rate label={t("Reading")} value={selected.prefill} />
            <Rate label={t("Writing")} value={selected.decode} />
            <strong>{selected.memory}</strong>
          </div>
          {(selected.decode.kind !== "estimate" || selected.prefill.kind !== "estimate") &&
            <p className="small muted">
              {t("Reference measurements may use a different model, build or quant. {value}", { value: [selected.decode.test, selected.decode.note].filter(Boolean).join(" · ") })}
            </p>}
          <p className="small muted">
            {selected.machine.id === "this-pc" ? t("{reason} Uses catalog rates only. One request at a time, with no loading, queue or network delays. Speeds can change with context. Ranges use the slower and faster reference rates and carry no probability guarantee.", { reason: thisPc?.reason ?? "" }) : t("Uses catalog rates only. One request at a time, with no loading, queue or network delays. Speeds can change with context. Ranges use the slower and faster reference rates and carry no probability guarantee.")}
          </p>
          <div className="workload-inputs">
            {fields.map(([key, label, min, max]) => (
              <TextInput key={key} type="number" label={t(label)} min={min} max={max} step={key === "deadline_s" ? "any" : 1}
                value={draft[key]} aria-invalid={bad?.[0] === key} onChange={(e) => update(key, e.target.value)} />
            ))}
          </div>
          <div className="row">
            <label className="check">
              <input type="checkbox" checked={conversation} onChange={(e) => setConversation(e.target.checked)} />
              {t("Continue one conversation")}
            </label>
            <Button size="sm" variant="ghost" onClick={() => { setDraft(initial); setConversation(false); }}>{t("Reset workload")}</Button>
          </div>
          <p className="small muted">
            {conversation ? t("Enter tokens per request. The shared prefix is extra input. Hidden thinking uses writing time. Each turn includes all previous inputs and visible replies. Hidden tokens stay out of history.") : t("Enter tokens per request. The shared prefix is extra input. Hidden thinking uses writing time. Each request starts fresh.")}
          </p>
          {bad ? <Notice tone="error">{bad[0] === "deadline_s" ? t("{bad} needs a number from {bad2} to {bad3}.", { bad: bad[1], bad2: bad[2], bad3: bad[3] }) : t("{bad} needs a whole number from {bad2} to {bad3}.", { bad: bad[1], bad2: bad[2], bad3: bad[3] })}</Notice> :
            plan === null ? <Notice tone="error">{t("Could not calculate this plan.")}{" "}<Button size="sm" onClick={() => { setReply(null); setRetry((n) => n + 1); }}>{t("Retry")}</Button></Notice> :
            !plan || !request ? <p role="status">{t("Calculating times…")}</p> :
            !plan.projections.length ? <Notice tone="warn">
              <div role="status">{t("This needs {required_context} tokens. The simulator assumes 8,192.", { required_context: plan.required_context.toLocaleString() })}</div>
              {plan.fitting_turns > 0
                ? <Button size="sm" onClick={() => update("turns", String(plan.fitting_turns))}>{plan.fitting_turns === 1 ? t("Use {fitting_turns} fitting turn", { fitting_turns: plan.fitting_turns }) : t("Use {fitting_turns} fitting turns", { fitting_turns: plan.fitting_turns })}</Button>
                : ` ${t("Reduce the prompt or output. Even the first request exceeds 8K.")}`}
            </Notice> :
            <PlanSummary plan={plan} req={request} projection={plan.projections[choices.indexOf(selected)]}
              setAnswer={(n) => update("answer", String(n))} />}
          <PlanTables model={model} quant={quant} choices={choices} selected={selected} alternatives={alternatives}
            plan={plan} onPick={choose} onQuant={(q) => { onQuant(q); showControls(); }} />
        </div>}
    </Drawer>}
  </>;
}
