import { useState } from "react";
import type { WorkloadPlan } from "../../lib/api";
import { estimateDecode, sizeAt, type SimModel } from "../../lib/simulator";
import { Button, Select, TableWrap } from "../ui";
import type { Setup } from "./WorkloadPlanner";
import { deadlines, duration } from "./workloadFormat";

interface Props {
  model: SimModel;
  quant: string;
  choices: Setup[];
  selected: Setup;
  alternatives: (Setup | null)[];
  plan?: WorkloadPlan | null;
  onPick: (setup: Setup) => void;
  onQuant: (q: string) => void;
}

function sources(setup: Setup) {
  return `${setup.prefill.kind} / ${setup.decode.kind}`;
}

export function PlanTables({ model, quant, choices, selected, alternatives, plan, onPick, onQuant }: Props) {
  const [panel, setPanel] = useState<"setups" | "quants" | null>(null);
  const [target, setTarget] = useState("any");
  const [evidence, setEvidence] = useState("any");
  if (!plan?.projections.length) return null;
  const pairs = choices.map((c, i) => ({ c, p: plan.projections[i] })).filter(({ c, p }) => {
    if (target !== "any" && p.deadline !== target) return false;
    if (evidence === "measured") return c.decode.kind === "measured" && c.prefill.kind === "measured";
    if (evidence === "decode") return c.decode.kind === "measured" || c.decode.kind === "reported";
    return true;
  });
  const valid = alternatives.filter((v): v is Setup => !!v);
  return <>
    <div className="row">
      <Button aria-expanded={panel === "setups"} onClick={() => setPanel(panel === "setups" ? null : "setups")}>Find setups by target</Button>
      {model.quants.length > 1 && <Button aria-expanded={panel === "quants"} onClick={() => setPanel(panel === "quants" ? null : "quants")}>Explore other quants</Button>}
    </div>
    {panel === "setups" && <>
      <p className="small muted">From the visible machines and engines, including This PC where available. Requires both reference rates and room at 8K. Measured and reported sources can use another model or format. Select a setup to inspect its reference notes. Times are rounded. Targets use unrounded values.</p>
      <div className="workload-pair">
        <Select label="First reply" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="any">Any time</option>
          {Object.entries(deadlines).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </Select>
        <Select label="Rate sources" value={evidence} onChange={(e) => setEvidence(e.target.value)}>
          <option value="any">All, including estimates</option>
          <option value="decode">Measured or reported writing</option>
          <option value="measured">Both measured</option>
        </Select>
      </div>
      <div className="small" role="status">{pairs.length} of {choices.length} setups match.{!pairs.length && " Try a longer target or include estimates."}</div>
      {!!pairs.length && <TableWrap maxHeight={330}>
        <table aria-label="Setups by first reply target">
          <thead><tr><th>Machine and engine</th><th>Read / write</th><th className="num">First reply</th><th>Target</th></tr></thead>
          <tbody>{pairs.map(({ c, p }) => <tr key={`${c.machine.id}/${c.engine.id}`} aria-current={c === selected ? true : undefined}>
            <td>
              <button className="link-button" type="button" onClick={() => onPick(c)}>{c.machine.name} · {c.engine.label}</button>
              <div className="small muted">{c.memory}</div>
            </td>
            <td className="small">{sources(c)}{c.decode.note && <div className="muted">{c.decode.note}</div>}</td>
            <td className="num">{duration(p.first_s)}</td>
            <td>{deadlines[p.deadline]}</td>
          </tr>)}</tbody>
        </table>
      </TableWrap>}
    </>}
    {panel === "quants" && <>
      <p className="small muted">Same workload on {selected.machine.name} · {selected.engine.label}. Selecting a quant also changes the simulator table. Smaller files can reduce quality.</p>
      <TableWrap maxHeight={330}>
        <table aria-label="Quant estimates for the selected setup">
          <thead><tr><th>Quant</th><th className="num">File</th><th>Fit at 8K</th><th>Read / write</th><th className="num">First reply</th><th>Target</th></tr></thead>
          <tbody>{model.quants.map((q, i) => {
            const c = alternatives[i];
            const p = c && plan.projections[choices.length + valid.indexOf(c)];
            return <tr key={q} aria-current={q === quant ? true : undefined}>
              <td>{c ? <button className="link-button mono" type="button" onClick={() => onQuant(q)}>{q}</button> : q}</td>
              <td className="num">{sizeAt(model, q).gb.toFixed(1)} GB</td>
              <td>{c?.memory ?? (estimateDecode(selected.machine, model, q).status === "no_fit" ? "Won't fit" : "No rates")}</td>
              <td className="small">{c ? sources(c) : "n/a"}</td>
              <td className="num">{p ? duration(p.first_s) : "n/a"}</td>
              <td>{p ? deadlines[p.deadline] : "n/a"}</td>
            </tr>;
          })}</tbody>
        </table>
      </TableWrap>
    </>}
  </>;
}
