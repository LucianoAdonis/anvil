// Two Code checks side by side: what got done, in what time, for what cost. Mostly read for a
// local model against a hosted one, where the paid side has a price and the local side has power.
import { useState } from "react";
import type { CodeSide } from "../../lib/api";
import { aboutUsd, taskTime } from "../../lib/format";
import { TableWrap } from "../ui";

const KWH_KEY = "anvil.electricity-price";

function savedPrice(): string {
  try { return localStorage.getItem(KWH_KEY) ?? ""; } catch { return ""; }
}

/** One plain sentence: the score, then the time. No winner is named from one task's difference. */
export function versusSentence(a: CodeSide, b: CodeSide): string | null {
  if (a.hosted === b.hosted) return null;
  const [local, paid] = a.hosted ? [b, a] : [a, b];
  const score = `Your local model solved ${local.solved} of ${local.tasks} and the hosted one ${paid.solved}.`;
  if (!(local.total_s > 0 && paid.total_s > 0)) return score;
  const ratio = local.total_s / paid.total_s;
  const times = ratio >= 1.1 ? `The local run took ${ratio.toFixed(1)} times as long.`
    : ratio <= 1 / 1.1 ? `The hosted run took ${(1 / ratio).toFixed(1)} times as long.`
    : "Both took about the same time.";
  return `${score} ${times}`;
}

export function CodeVersus({ a, b, nameA, nameB }: { a: CodeSide; b: CodeSide; nameA: string; nameB: string }) {
  const [price, setPrice] = useState(savedPrice);
  const perKwh = /^\d*[.,]?\d+$/.test(price.trim()) ? Number(price.trim().replace(",", ".")) : null;
  const sides = [{ s: a, tag: "A", name: nameA }, { s: b, tag: "B", name: nameB }];
  const power = sides.some(({ s }) => s.gpu_wh != null);
  const sentence = versusSentence(a, b);

  const cost = (s: CodeSide) => {
    if (s.cost_usd != null) return aboutUsd(s.cost_usd);
    if (s.hosted) return "not known";
    if (s.gpu_wh == null) return "not measured";
    return `${s.gpu_wh.toFixed(1)} Wh${perKwh != null ? `, ${aboutUsd((s.gpu_wh / 1000) * perKwh)}` : ""}`;
  };

  const save = (v: string) => {
    setPrice(v);
    try { localStorage.setItem(KWH_KEY, v); } catch { /* kept for this view only */ }
  };

  return (
    <section className="stack" aria-label="Work, time and cost">
      <h3>Work, time and cost</h3>
      {sentence && <p>{sentence}</p>}
      <TableWrap>
        <table aria-label="Code check totals">
          <thead><tr><th>Run</th><th>Where</th><th className="num">Solved</th><th className="num">Total time</th><th className="num">Per task</th><th className="num">Cost</th></tr></thead>
          <tbody>
            {sides.map(({ s, tag, name }) => (
              <tr key={tag}>
                <td>{tag} {name}</td>
                <td>{s.hosted ? "Hosted" : "Local"}</td>
                <td className="num mono">{s.solved} of {s.tasks}</td>
                <td className="num mono">{taskTime(s.total_s)}</td>
                <td className="num mono">{taskTime(s.median_seconds)}</td>
                <td className="num mono">{cost(s)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {power && (
        <label>
          Electricity price ($ per kWh, optional)
          <input inputMode="decimal" value={price} onChange={(e) => save(e.target.value)} placeholder="0.20" />
        </label>
      )}
      <p className="small muted">
        Ten tasks are few: a difference of one or two can be chance. Per task is the middle value. A hosted cost is estimated from the reported tokens and the prices you typed. Local energy covers the GPU only, not the whole PC or its price.
      </p>
    </section>
  );
}
