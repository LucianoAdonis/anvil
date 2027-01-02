import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, type BenchResult, type EngineKind, type ShareSubmission } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Modal, Notice, TextInput } from "../ui";
import { t } from "../../lib/i18n";

/** Session flag: the user asked not to see the preview again until Anvil restarts. */
const SKIP_KEY = "anvil.share.skipPreview";

export function sharePreviewSkipped(): boolean {
  try {
    return window.sessionStorage.getItem(SKIP_KEY) === "1";
  } catch {
    return false;
  }
}

function setSkip(on: boolean) {
  try {
    if (on) window.sessionStorage.setItem(SKIP_KEY, "1");
    else window.sessionStorage.removeItem(SKIP_KEY);
  } catch {
    /* no storage */
  }
}

/** Results that can go to the community: not invalid, not imported, with a hardware summary,
 *  and not already shared. The server checks again; this keeps buttons off rows it would refuse. */
export function canShare(r: BenchResult): boolean {
  // Tool checks are not shared yet: the community server has no schema for them.
  return r.validity !== "invalid" && r.source !== "llmbench" && r.run_type !== "imported" && r.run_type !== "tool-check" && r.run_type !== "code-check" && !!r.hardware && !r.shared;
}

/** The payload as labelled rows, in the order a person reads it. Every field sent is listed. */
export function shareFields(s: ShareSubmission): [string, string][] {
  const rows: [string, string][] = [
    [t("Model name (public)"), s.model],
    [t("Engine"), `${ENGINE_NAMES[s.engine as EngineKind] ?? s.engine}${s.engine_version ? ` ${s.engine_version}` : ""}`],
    [t("Run##noun"), `${s.run_type ?? "suite"}, suite ${s.suite}`],
    [t("Thinking"), s.thinking_observed && s.thinking_observed !== s.thinking ? t("requested {thinking}, observed {thinking_observed}", { thinking: t(s.thinking), thinking_observed: s.thinking_observed }) : s.thinking],
    [t("Context and slots"), t("{context} context, {parallel} slots", { context: s.context ?? t("not reported"), parallel: s.parallel ?? t("not reported") })],
    [t("Quant and KV cache"), `${s.quant ?? "unknown"}, KV ${s.kv_type ?? "unknown"}`],
    [t("Hardware"), `${s.hardware.os}; ${s.hardware.cpu}; ${s.hardware.ram_gb} GB RAM; ${s.hardware.gpus.join(", ") || "no GPU"}; ${s.hardware.vram_gb} GB VRAM`],
  ];
  if (s.scenarios.length > 0) rows.push([t("Speed numbers"), t("{scenarios}: medians of time to first token, prefill, decode and total tok/s, output length, errors", { scenarios: s.scenarios.map((x) => x.id).join(", ") })]);
  if (s.quality) rows.push([t("Quality"), t("{passed} of {questions} right, time and tokens (never the questions or answers)", { passed: s.quality.passed, questions: s.quality.questions })]);
  if (s.agents) rows.push(["Multi-agent", t("{levels} agents: throughput, latency, fairness, cache reuse", { levels: s.agents.levels.map((l) => l.agents).join(", ") })]);
  rows.push([t("Validity"), s.validity + (s.settings_not_verified ? t(", settings not verified ({settings_mismatch})", { settings_mismatch: (s.settings_mismatch ?? []).join(", ") }) : "")]);
  rows.push([t("Result"), t("{result_id}, run at {created_at}, Anvil {anvil_version}", { result_id: s.result_id, created_at: s.created_at, anvil_version: s.anvil_version })]);
  rows.push([t("Install id"), t("Hidden here. Anvil sends a random ID so you can withdraw this result. The server keeps only a hash of it.")]);
  return rows;
}

/**
 * Asks before results leave the machine. One result: the exact payload as a field list, its raw
 * JSON, and the public model name to edit. Several: a confirm step with the count.
 */
export default function ShareDialog({ results, onShare, onClose }: { results: BenchResult[]; onShare: (model: string | null, skip: boolean) => void; onClose: () => void }) {
  const one = results.length === 1 ? results[0] : null;
  const [preview, setPreview] = useState<ShareSubmission | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [skip, setSkipState] = useState(false);

  useEffect(() => {
    if (!one) return;
    let live = true;
    api
      .resultSharePreview(one.id)
      .then((p) => {
        if (!live) return;
        setPreview(p);
        setModel(p.model);
      })
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [one]);

  // Never silently fall back to the original model if the user clears a private name.
  const name = model.trim();
  const invalidName = !!preview && (!name || name.includes("\\") || name.startsWith("/") || name.includes(":/") ||
    (name.includes("/") && name.toLowerCase().endsWith(".gguf")));
  const shown = preview ? { ...preview, install_id: "[private]", model: name } : null;
  const renamed = preview && model.trim() && model.trim() !== preview.model ? model.trim() : null;
  const confirm = () => {
    setSkip(skip);
    onShare(renamed, skip);
  };

  return (
    <Modal
      title={one ? t("Share this result?") : t("Share {n} results?", { n: results.length })}
      onClose={onClose}
      width={640}
      footer={
        <>
          {one && (
            <label className="row small" style={{ marginRight: "auto" }}>
              <input type="checkbox" checked={skip} onChange={(e) => setSkipState(e.target.checked)} />{" "}
              {t("Do not ask again until Anvil restarts")}
            </label>
          )}
          <Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" icon="share" disabled={!!one && (!preview || invalidName)} onClick={confirm} data-autofocus>
            {one ? t("Share") : t("Share {n} results", { n: results.length })}
          </Button>
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      {one && !preview && !error && <p className="muted">{t("Preparing what would be sent...")}</p>}
      {shown && (
        <>
          <p className="muted">{t("Review these fields before sharing. Only the private install ID is hidden below.")}</p>
          <TextInput label={t("Public model name")} hint={t("Rename it if the name says more than you want public (a private fine-tune's tag, say).")} value={model} onChange={(e) => setModel(e.target.value)} maxLength={200} />
          {invalidName && <Notice tone="warn">{t("Enter a public model name without a file path.")}</Notice>}
          <table className="share-fields">
            <tbody>
              {shareFields(shown).map(([k, v]) => (
                <tr key={k}>
                  <th scope="row">{k}</th>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <details>
            <summary>{t("View JSON with private ID hidden")}</summary>
            <pre className="mono small" style={{ maxHeight: 280, overflow: "auto" }}>{JSON.stringify(shown, null, 2)}</pre>
          </details>
        </>
      )}
      {!one && (
        <>
          <p>{t("Each result sends its model name, engine and version, run type, thinking state, context, slots, quant, KV cache type, speed or quality numbers, a hardware summary (OS, CPU, RAM, GPUs, VRAM), its id and time, and a random install id the server keeps only as a hash. Share one at a time to see and edit each payload.")}</p>
          <ul className="small">
            {results.map((r) => (
              <li key={r.id}>
                {t("{model} on {engine_names}, {run_type}", { model: r.model, engine_names: ENGINE_NAMES[r.engine as EngineKind] ?? r.engine, run_type: r.run_type ?? t("suite") })}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
