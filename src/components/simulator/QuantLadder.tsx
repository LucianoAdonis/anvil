// Quality by quantization: typical figures from public tests, never a score for the model picked.
// Data: data/simulator.json (quants, quality). docs/SIMULATOR.md.
import { fromData } from "../../lib/fromData";
import { SIM, sizeAt, type SimModel } from "../../lib/simulator";
import { Badge } from "../ui";
import { ForNewcomers, Verdict } from "../../lib/experience";
import { t } from "../../lib/i18n";

function pctOfFull(mmlu: number | null): string {
  if (mmlu == null) return "n/a";
  // A quant can score a hair above full precision (test noise): show that as 100%.
  return `${Math.min(100, Math.round((mmlu / SIM.quality.baseline_mmlu) * 1000) / 10)}%`;
}

export function QuantLadder({ model, quant, onPick }: { model: SimModel; quant: string; onPick?: (q: string) => void }) {
  // A model with one native format (gpt-oss) still shows the ladder, for reading, not picking.
  const native = model.quants.length === 1;
  const rows = native ? SIM.quants.filter((q) => q.id !== "MXFP4") : SIM.quants.filter((q) => model.quants.includes(q.id));
  return (
    <div className="stack">
      {native && (
        <p className="small muted">
          {t("{name} ships in one format ({quant}), so there is nothing to choose. The ladder below is for other models.", { name: model.name, quant: model.quant })}
        </p>
      )}
      <div className="table-wrap">
        <table className="quant-ladder">
          <thead>
            <tr>
              <th>{t("Quant")}</th>
              <th className="num">{t("Bits per weight")}</th>
              <th className="num">{native ? t("File") : t("{name} file", { name: model.name })}</th>
              <th>{t("What you get")}</th>
              <th className="num" title={t("Median KL divergence from full precision, Mistral 7B. Lower is closer.")}>{t("Drift (KLD)")}</th>
              <th className="num" title={t("How often the most likely next token changes, Mistral 7B")}>{t("Top token changes")}</th>
              <th className="num" title={t("MMLU as a share of full precision, Gemma 3 27B, Unsloth quants")}>{t("MMLU kept")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((q) => {
              const sel = q.id === quant;
              const pickable = model.quants.includes(q.id) && onPick;
              return (
                <tr key={q.id} className={sel ? "selected" : undefined} aria-current={sel ? "true" : undefined}>
                  <td>
                    {pickable ? (
                      <button type="button" className="link-button mono" onClick={() => onPick(q.id)} aria-label={t("Use {id}", { id: q.id })}>{q.id}</button>
                    ) : (
                      <span className="mono">{q.id}</span>
                    )}
                  </td>
                  <td className="num">{q.bpw.toFixed(2)}</td>
                  <td className="num">{native ? "" : `${sizeAt(model, q.id).gb.toFixed(1)} GB`}</td>
                  <td>
                    <Badge tone={q.tone}>{fromData(q.label)}</Badge>
                    <Verdict><div className="small muted">{fromData(q.text)}</div></Verdict>
                  </td>
                  <td className="num">{q.kld != null ? q.kld.toFixed(4) : "n/a"}</td>
                  <td className="num">{q.top_diff != null ? `${q.top_diff.toFixed(1)}%` : "n/a"}</td>
                  <td className="num">{pctOfFull(q.mmlu)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="small muted"><strong>{t("Typical values.")}</strong> {fromData(SIM.quality.note)}</p>
      <ForNewcomers>
        <ul className="small">
          {SIM.quality.rules.map((r) => <li key={r}>{fromData(r)}</li>)}
        </ul>
      </ForNewcomers>
      <ul className="small subtle" aria-label={t("Quality sources")}>
        {SIM.quality.sources.map((s) => (
          <li key={s.id}>{fromData(s.text)} <a href={s.url} target="_blank" rel="noreferrer">{t("Source")}</a></li>
        ))}
      </ul>
    </div>
  );
}
