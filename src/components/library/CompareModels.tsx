import { msg, t } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { api, modelBytes, type FitEstimate, type GgufInfo, type LibraryFile } from "../../lib/api";
import { bytes, num, quantOf } from "../../lib/format";
import { Button, Modal, TableWrap } from "../ui";

export const CACHE_TYPES = ["f16", "q8_0", "q4_0"];
export const FIT_TEXT = { fits_vram: msg("Fits GPU"), partial_offload: msg("CPU offload"), does_not_fit: msg("Too large") };

function delta(value: number, base: number) {
  return value === base ? t("Same") : `${value > base ? "+" : "−"}${bytes(Math.abs(value - base))}`;
}

/** Only filenames and the visible numerical estimates go into clipboard notes. */
function copyText(models: LibraryFile[], fits: (FitEstimate | null)[], context: number, cache: string) {
  return [
    t("GGUF memory estimates, {context} tokens, {cache} KV cache, 4 automatic slots sharing the cache", { context, cache }),
    ...models.map((m, i) => {
      const file = m.file_name.split(/[\\/]/).pop()?.replace(/[\r\n\t]/g, " ");
      const fit = fits[i];
      return t("{file} · weights {m} · {verdict}", { file: file ?? "", m: bytes(modelBytes(m)), verdict: fit ? t("total {total_bytes} · KV {kv_cache_bytes} · {verdict}", { total_bytes: bytes(fit.total_bytes), kv_cache_bytes: bytes(fit.kv_cache_bytes), verdict: t(FIT_TEXT[fit.verdict]) }) : t("estimate unavailable") });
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
      if (seq === copySeq.current) setCopyStatus(t("Copied without paths"));
    } catch {
      if (seq === copySeq.current) setCopyStatus(t("Clipboard unavailable"));
    }
  };
  const base = fits[reference];
  const rows: [string, (model: LibraryFile, index: number) => React.ReactNode][] = [
    [t("Architecture"), (_, i) => headers[i] === null ? t("Header unavailable") : headers[i]?.architecture ?? (headers.length ? t("Unknown") : t("Reading…"))],
    [t("Trained context"), (_, i) => {
      const limit = headers[i]?.context_length;
      return limit ? <>{num(limit)}{context > limit && <div className="bad-text">{t("Above trained context")}</div>}</> : t("Unknown");
    }],
    [t("Quantization"), (m) => quantOf(m.file_name) ?? t("Unknown")],
    [t("Weights on disk"), (m) => bytes(modelBytes(m))],
    [t("KV cache"), (_, i) => fits[i] ? bytes(fits[i].kv_cache_bytes) : "n/a"],
    [t("Estimated total"), (_, i) => fits[i] ? <strong>{bytes(fits[i].total_bytes)}</strong> : fits.length ? t("Estimate unavailable") : t("Checking…")],
    [t("Total vs reference"), (_, i) => i === reference ? t("Reference") : base && fits[i] ? delta(fits[i].total_bytes, base.total_bytes) : "n/a"],
    [t("GPU margin"), (_, i) => {
      const fit = fits[i];
      if (fit?.vram_bytes == null) return t("Unknown");
      const left = fit.vram_bytes - fit.total_bytes;
      return left >= 0 ? t("{left} left", { left: bytes(left) }) : t("{left} over", { left: bytes(-left) });
    }],
    [t("Memory fit"), (_, i) => fits[i] ? t(FIT_TEXT[fits[i].verdict]) : "n/a"],
  ];
  return (
    <Modal title={t("Compare local models")} className="gguf-comparison" width={980} onClose={onClose}
      footer={<>
        <span className="small muted" role="status">{copyStatus}</span>
        <Button onClick={() => setRevision(revision + 1)} icon="refresh">{t("Refresh")}</Button>
        <Button onClick={copy} disabled={!fits.some(Boolean)}>{t("Copy estimates")}</Button>
        <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
      </>}>
      <div className="stack">
        <p className="small muted">{t("These are memory estimates for one model at a time, with four automatic slots sharing the cache. No models are loaded. Launch settings stay unchanged.")}</p>
        <div className="row">
          <label>{t("Context")}
            <select value={context} onChange={(e) => setContext(Number(e.target.value))}>
              {[4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288].map((c) => <option key={c} value={c}>{c / 1024}K</option>)}
            </select>
          </label>
          <label>{t(t("KV cache"))}
            <select value={cache} onChange={(e) => setCache(e.target.value)}>
              {CACHE_TYPES.map((k) => <option key={k}>{k}</option>)}
            </select>
          </label>
        </div>
        <TableWrap>
          <table aria-label={t("Local GGUF comparison")}>
            <thead><tr>
              <th scope="col">{t("Model")}</th>
              {models.map((m, i) => (
                <th key={m.path} scope="col">
                  <div>{m.file_name}</div>
                  <div className="small muted">{m.repo ?? m.root}</div>
                  <Button variant="ghost" size="sm" aria-pressed={reference === i} onClick={() => setReference(i)}>{reference === i ? t("Reference model") : t("Set reference")}</Button>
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
        <p className="small muted">{t("Totals include weights, KV cache, estimated overhead and any automatically selected vision projector. GPU margin shows the difference between those totals and estimated usable GPU memory.")}</p>
      </div>
    </Modal>
  );
}
