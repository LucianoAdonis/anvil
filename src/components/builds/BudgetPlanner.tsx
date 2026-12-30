import { msg, rich, t } from "../../lib/i18n";
import { fromData } from "../../lib/fromData";
import { useState } from "react";
import { buildsApi, type BuildView, type BudgetComparison, type BudgetChoice, type BudgetPlacement } from "../../lib/api";
import { GIB, bytes, errorText } from "../../lib/format";
import { Button, TableWrap, Select, TextInput } from "../ui";
import "./budget.css";

const inputs = [
  ["gpu_gib", msg("GPU budget (GiB)")],
  ["ram_gib", msg("Total RAM (GiB)")],
  ["gpu_reserve_gib", msg("Leave GPU free (GiB)")],
  ["ram_reserve_gib", msg("Leave RAM free (GiB)")],
] as const;
const fitText = { fits: msg("GPU with headroom"), tight: msg("Tight on GPU"), offload: msg("Uses RAM"), too_big: msg("Too large") };
const PAGE = 24;
function placement(p: BudgetPlacement) {
  return (
    <>
      <strong>{t(fitText[p.fit])}</strong>
      {p.extra_gpu_bytes > 0 && <div className="small subtle">{t("+{extra_gpu_bytes} GPU for headroom", { extra_gpu_bytes: bytes(p.extra_gpu_bytes) })}</div>}
      {p.extra_ram_bytes > 0 && <div className="small subtle">{t("+{extra_ram_bytes} RAM for offload", { extra_ram_bytes: bytes(p.extra_ram_bytes) })}</div>}
    </>
  );
}

function initial(view: BuildView) {
  const shared = view.tier.kind === "apple" || view.tier.kind === "apu";
  const { vram_bytes, ram_bytes } = view.budget;
  return {
    gpu_gib: String(vram_bytes / GIB),
    ram_gib: String((ram_bytes + (shared ? vram_bytes : 0)) / GIB),
    gpu_reserve_gib: "0",
    ram_reserve_gib: "0",
    shared,
    vision: false,
  };
}

export default function BudgetPlanner({ view }: { view: BuildView }) {
  const [draft, setDraft] = useState(() => initial(view));
  const [data, setData] = useState<BudgetComparison>();
  const [group, setGroup] = useState<BudgetChoice[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(PAGE);

  function edit(patch: Partial<typeof draft>) {
    setDraft({ ...draft, ...patch });
    setData(undefined);
    setError("");
  }
  function reset() {
    edit(initial(view));
    setGroup([]);
    setQuery("");
    setFilter("all");
    setLimit(PAGE);
  }
  function changeGroup(next: BudgetChoice[]) {
    setGroup(next);
    if (data) setData({ ...data, stack: null });
  }
  async function check() {
    setBusy(true);
    setError("");
    try {
      const result = await buildsApi.buildBudget(
        view.budget,
        {
          gpu_gib: Number(draft.gpu_gib),
          ram_gib: Number(draft.ram_gib),
          shared: draft.shared,
          gpu_reserve_gib: Number(draft.gpu_reserve_gib),
          ram_reserve_gib: Number(draft.ram_reserve_gib),
        },
        draft.vision,
        group,
      );
      setData(result);
      setLimit(PAGE);
    } catch (e) {
      setError(errorText(e));
      setData(undefined);
    } finally {
      setBusy(false);
    }
  }
  const rows = (data?.options ?? []).filter((r) => {
    if (filter === "changes" && r.load.before.fit === r.load.after.fit) return false;
    if (filter === "gpu" && r.load.after.fit !== "fits") return false;
    if (filter === "available" && r.load.after.fit === "too_big") return false;
    const text = [r.name, r.choice.model_id, r.choice.quant].join(" ").toLowerCase();
    return query
      .toLowerCase()
      .trim()
      .split(/\s+/)
      .every((s) => text.includes(s));
  });
  return (
    <details className="budget-planner">
      <summary>{t("Compare memory budgets")}</summary>
      <p className="small">
        {t("Use {name} as the starting point and try a different budget. On a shared-memory computer, the GPU budget comes out of total RAM. Reserve space for the operating system, context and other work.", { name: fromData(view.tier.name) })}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <fieldset disabled={busy}>
          <legend className="sr-only">{t("Proposed memory budget")}</legend>
          <div className="budget-inputs">
            {inputs.map(([field, label]) => (
              <TextInput
                key={field}
                type="number"
                required
                label={t(label)}
                min={0}
                step="any"
                value={draft[field]}
                onChange={(e) => edit({ [field]: e.target.value })}
              />
            ))}
          </div>
          <div className="row">
            <label>
              <input type="checkbox" checked={draft.shared} onChange={(e) => edit({ shared: e.target.checked })} />
              {t("Shared memory")}
            </label>
            <label>
              <input type="checkbox" checked={draft.vision} onChange={(e) => edit({ vision: e.target.checked })} />
              {t("Include listed vision projectors")}
            </label>
          </div>
          {!!group.length && (
            <div className="row">
              {group.map((c) => (
                <Button size="sm" key={c.model_id} title={t("Remove from group")} onClick={() => changeGroup(group.filter((r) => r !== c))}>
                  {t("Remove {model_id} {quant}", { model_id: c.model_id, quant: c.quant })}
                </Button>
              ))}
            </div>
          )}
          <div className="row">
            <Button size="sm" type="submit" variant="primary">
              {busy ? t("Checking…") : group.length > 1 ? t("Check {group} together", { group: group.length }) : t("Check model sizes")}
            </Button>
            <Button size="sm" variant="ghost" onClick={reset}>
              {t("Reset to tier")}
            </Button>
          </div>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
      {data && (
        <div className="stack">
          <p className="small">
            {t("Proposed after reservations · {vram_bytes} GPU · {ram_bytes} RAM for offload", { vram_bytes: bytes(data.proposed.vram_bytes), ram_bytes: bytes(data.proposed.ram_bytes) })}
          </p>
          {data.stack && (
            <div role="status" className="budget-total">
              <strong>{t("Together in memory")}</strong>
              <div>
                {t("{resident_bytes} weights · {disk_bytes} on disk · {projector_bytes} in projectors", { resident_bytes: bytes(data.stack.resident_bytes), disk_bytes: bytes(data.stack.disk_bytes), projector_bytes: bytes(data.stack.projector_bytes) })}
              </div>
              <div>{t("Starting budget · {fit}", { fit: t(fitText[data.stack.before.fit]) })}</div>
              <div>{rich("Proposed · {after}", { after: placement(data.stack.after) })}</div>
            </div>
          )}
          <div className="budget-inputs">
            <TextInput
              type="search"
              label={t("Search catalog entries")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(PAGE);
              }}
            />
            <Select
              label={t("Show catalog entries")}
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setLimit(PAGE);
              }}
            >
              <option value="all">{t("All sizes")}</option>
              <option value="changes">{t("Changed fit")}</option>
              <option value="gpu">{t("GPU with headroom")}</option>
              <option value="available">{t("Fits with or without offload")}</option>
            </Select>
          </div>
          <div className="small subtle">
            {t("Select one quant per model, up to four models. This estimate allows 20% GPU headroom or uses up to 70% of offload RAM. Disk-only tables do not count as weights. Engine overhead and KV cache usage vary.")}
          </div>
          <span className="small" role="status">
            {t("{rows} catalog entries", { rows: rows.length })}
          </span>
          {!!rows.length && (
            <TableWrap>
              <table aria-label={t("Catalog memory comparison")}>
                <thead>
                  <tr>
                    <th>{t("Include")}</th>
                    <th>{t("Model")}</th>
                    <th>{t("Weights")}</th>
                    <th>{t("On disk")}</th>
                    <th>{t("Starting fit")}</th>
                    <th>{t("Proposed fit")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, limit).map(({ choice, name, load }) => {
                    const pick = group.find((c) => c.model_id === choice.model_id);
                    const checked = pick?.quant === choice.quant;
                    return (
                      <tr key={JSON.stringify(choice)}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={t("Include {name} {quant}", { name, quant: choice.quant })}
                            checked={checked}
                            disabled={busy || (!checked && (!!pick || group.length >= 4))}
                            onChange={() => changeGroup(checked ? group.filter((c) => c !== pick) : [...group, choice])}
                          />
                        </td>
                        <td>
                          {name}
                          <div className="small subtle">{choice.quant}</div>
                        </td>
                        <td>
                          {bytes(load.resident_bytes)}
                          {load.projector_bytes > 0 && <div className="small subtle">{t("Includes {projector_bytes} projector", { projector_bytes: bytes(load.projector_bytes) })}</div>}
                        </td>
                        <td>{bytes(load.disk_bytes)}</td>
                        <td>{t(fitText[load.before.fit])}</td>
                        <td>{placement(load.after)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          )}
          {rows.length > limit && (
            <Button size="sm" onClick={() => setLimit(limit + PAGE)}>
              {t("Show more models")}
            </Button>
          )}
        </div>
      )}
    </details>
  );
}
