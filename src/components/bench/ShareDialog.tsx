import { useEffect, useState } from "react";
import { api, ENGINE_NAMES, type BenchResult, type EngineKind, type ShareSubmission } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Modal, Notice, TextInput } from "../ui";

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
    ["Model name (public)", s.model],
    ["Engine", `${ENGINE_NAMES[s.engine as EngineKind] ?? s.engine}${s.engine_version ? ` ${s.engine_version}` : ""}`],
    ["Run", `${s.run_type ?? "suite"}, suite ${s.suite}`],
    ["Thinking", s.thinking_observed && s.thinking_observed !== s.thinking ? `requested ${s.thinking}, observed ${s.thinking_observed}` : s.thinking],
    ["Context and slots", `${s.context ?? "not reported"} context, ${s.parallel ?? "not reported"} slots`],
    ["Quant and KV cache", `${s.quant ?? "unknown"}, KV ${s.kv_type ?? "unknown"}`],
    ["Hardware", `${s.hardware.os}; ${s.hardware.cpu}; ${s.hardware.ram_gb} GB RAM; ${s.hardware.gpus.join(", ") || "no GPU"}; ${s.hardware.vram_gb} GB VRAM`],
  ];
  if (s.scenarios.length > 0) rows.push(["Speed numbers", `${s.scenarios.map((x) => x.id).join(", ")}: medians of time to first token, prefill, decode and total tok/s, output length, errors`]);
  if (s.quality) rows.push(["Quality", `${s.quality.passed} of ${s.quality.questions} right, time and tokens (never the questions or answers)`]);
  if (s.agents) rows.push(["Multi-agent", `${s.agents.levels.map((l) => l.agents).join(", ")} agents: throughput, latency, fairness, cache reuse`]);
  rows.push(["Validity", s.validity + (s.settings_not_verified ? `, settings not verified (${(s.settings_mismatch ?? []).join(", ")})` : "")]);
  rows.push(["Result", `${s.result_id}, run at ${s.created_at}, Anvil ${s.anvil_version}`]);
  rows.push(["Install id", `${s.install_id} (random, made for sharing; the server keeps only a hash of it)`]);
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

  const shown = preview ? { ...preview, model: model.trim() || preview.model } : null;
  const renamed = preview && model.trim() && model.trim() !== preview.model ? model.trim() : null;
  const confirm = () => {
    setSkip(skip);
    onShare(renamed, skip);
  };

  return (
    <Modal
      title={one ? "Share this result?" : `Share ${results.length} results?`}
      onClose={onClose}
      width={640}
      footer={
        <>
          {one && (
            <label className="row small" style={{ marginRight: "auto" }}>
              <input type="checkbox" checked={skip} onChange={(e) => setSkipState(e.target.checked)} /> Do not ask again until Anvil restarts
            </label>
          )}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon="share" disabled={!!one && !preview} onClick={confirm} data-autofocus>
            {one ? "Share" : `Share ${results.length} results`}
          </Button>
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      {one && !preview && !error && <p className="muted">Preparing what would be sent...</p>}
      {shown && (
        <>
          <p className="muted">This is everything sent to the community list. You can withdraw it later from the result's row.</p>
          <TextInput label="Public model name" hint="Rename it if the name says more than you want public (a private fine-tune's tag, say)." value={model} onChange={(e) => setModel(e.target.value)} maxLength={200} />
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
            <summary>View raw JSON</summary>
            <pre className="mono small" style={{ maxHeight: 280, overflow: "auto" }}>{JSON.stringify(shown, null, 2)}</pre>
          </details>
        </>
      )}
      {!one && (
        <>
          <p>Each result sends its model name, engine and version, run type, thinking state, context, slots, quant, KV cache type, speed or quality numbers, a hardware summary (OS, CPU, RAM, GPUs, VRAM), its id and time, and a random install id the server keeps only as a hash. Share one at a time to see and edit each payload.</p>
          <ul className="small">
            {results.map((r) => (
              <li key={r.id}>
                {r.model} on {ENGINE_NAMES[r.engine as EngineKind] ?? r.engine}, {r.run_type ?? "suite"}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
