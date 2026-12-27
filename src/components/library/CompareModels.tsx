import { useEffect, useRef, useState } from "react";
import { api, modelBytes, type FitEstimate, type GgufInfo, type LibraryFile } from "../../lib/api";
import { bytes, num, quantOf } from "../../lib/format";
import { Button, Modal, TableWrap } from "../ui";

export const CACHE_TYPES = ["f16", "q8_0", "q4_0"];
export const FIT_TEXT = { fits_vram: "Fits GPU", partial_offload: "CPU offload", does_not_fit: "Too large" };

function delta(value: number, base: number) {
  return value === base ? "Same" : `${value > base ? "+" : "−"}${bytes(Math.abs(value - base))}`;
}

/** Only filenames and the visible numerical estimates go into clipboard notes. */
function copyText(models: LibraryFile[], fits: (FitEstimate | null)[], context: number, cache: string) {
  return [
    `GGUF memory estimates, ${context} tokens, ${cache} KV cache, 4 automatic slots sharing the cache`,
    ...models.map((m, i) => {
      const file = m.file_name.split(/[\\/]/).pop()?.replace(/[\r\n\t]/g, " ");
      const fit = fits[i];
      return `${file} · weights ${bytes(modelBytes(m))} · ${fit ? `total ${bytes(fit.total_bytes)} · KV ${bytes(fit.kv_cache_bytes)} · ${FIT_TEXT[fit.verdict]}` : "estimate unavailable"}`;
    }),
  ].join("\n");
}

/** A read-only comparison. Parent passes the same ordered selection for the lifetime of this dialog. */
export default function CompareModels({ models, onClose }: { models: LibraryFile[]; onClose: () => void }) {
  const [context, setContext] = useState(32768);
  const [cache, setCache] = useState("f16");
  const [reference, setReference] = useState(0);
  const [headers, setHeaders] = useState<(GgufInfo | null)[]>([]);
  const [fits, setFits] = useState<(FitEstimate | null)[]>([]);
  const copySeq = useRef(0);
  const [copyStatus, setCopyStatus] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    setHeaders([]);
    Promise.all(models.map((m) => api.ggufInfo(m.path).catch(() => null))).then((next) => {
      if (live) setHeaders(next);
    });
    return () => { live = false; };
  }, [models, revision]);
  useEffect(() => {
    let live = true;
    setFits([]);
    ++copySeq.current;
    setCopyStatus("");
    Promise.all(models.map((m) => api.fitEstimate(m.path, context, cache).catch(() => null))).then((next) => {
      if (live) setFits(next);
    });
    return () => { live = false; };
  }, [models, context, cache, revision]);

  const copy = async () => {
    const seq = ++copySeq.current;
    try {
      await navigator.clipboard.writeText(copyText(models, fits, context, cache));
      if (seq === copySeq.current) setCopyStatus("Copied without paths");
    } catch {
      if (seq === copySeq.current) setCopyStatus("Clipboard unavailable");
    }
  };
  const base = fits[reference];
  const rows: [string, (model: LibraryFile, index: number) => React.ReactNode][] = [
    ["Architecture", (_, i) => headers[i] === null ? "Header unavailable" : headers[i]?.architecture ?? (headers.length ? "Unknown" : "Reading…")],
    ["Trained context", (_, i) => {
      const limit = headers[i]?.context_length;
      return limit ? <>{num(limit)}{context > limit && <div className="bad-text">Above trained context</div>}</> : "Unknown";
    }],
    ["Quantization", (m) => quantOf(m.file_name) ?? "Unknown"],
    ["Weights on disk", (m) => bytes(modelBytes(m))],
    ["KV cache", (_, i) => fits[i] ? bytes(fits[i].kv_cache_bytes) : "n/a"],
    ["Estimated total", (_, i) => fits[i] ? <strong>{bytes(fits[i].total_bytes)}</strong> : fits.length ? "Estimate unavailable" : "Checking…"],
    ["Total vs reference", (_, i) => i === reference ? "Reference" : base && fits[i] ? delta(fits[i].total_bytes, base.total_bytes) : "n/a"],
    ["GPU margin", (_, i) => {
      const fit = fits[i];
      if (fit?.vram_bytes == null) return "Unknown";
      const left = fit.vram_bytes - fit.total_bytes;
      return `${bytes(Math.abs(left))} ${left >= 0 ? "left" : "over"}`;
    }],
    ["Memory fit", (_, i) => fits[i] ? FIT_TEXT[fits[i].verdict] : "n/a"],
  ];
  return (
    <Modal title="Compare local models" className="gguf-comparison" width={980} onClose={onClose}
      footer={<>
        <span className="small muted" role="status">{copyStatus}</span>
        <Button onClick={() => setRevision(revision + 1)} icon="refresh">Refresh</Button>
        <Button onClick={copy} disabled={!fits.some(Boolean)}>Copy estimates</Button>
        <Button variant="primary" onClick={onClose}>Done</Button>
      </>}>
      <div className="stack">
        <p className="small muted">These are memory estimates for one model at a time, with four automatic slots sharing the cache. No models are loaded. Launch settings stay unchanged.</p>
        <div className="row">
          <label>Context
            <select value={context} onChange={(e) => setContext(Number(e.target.value))}>
              {[4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288].map((c) => <option key={c} value={c}>{c / 1024}K</option>)}
            </select>
          </label>
          <label>KV cache
            <select value={cache} onChange={(e) => setCache(e.target.value)}>
              {CACHE_TYPES.map((k) => <option key={k}>{k}</option>)}
            </select>
          </label>
        </div>
        <TableWrap>
          <table aria-label="Local GGUF comparison">
            <thead><tr>
              <th scope="col">Model</th>
              {models.map((m, i) => (
                <th key={m.path} scope="col">
                  <div>{m.file_name}</div>
                  <div className="small muted">{m.repo ?? m.root}</div>
                  <Button variant="ghost" size="sm" aria-pressed={reference === i} onClick={() => setReference(i)}>{reference === i ? "Reference model" : "Set reference"}</Button>
                </th>
              ))}
            </tr></thead>
            <tbody>
              {rows.map(([label, cell]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  {models.map((m, i) => <td key={m.path}>{cell(m, i)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
        <p className="small muted">Totals include weights, KV cache, estimated overhead and any automatically selected vision projector. GPU margin shows the difference between those totals and estimated usable GPU memory.</p>
      </div>
    </Modal>
  );
}
