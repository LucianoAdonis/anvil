import { useEffect, useMemo, useState } from "react";
import { api, type FitEstimate } from "../../lib/api";
import { bytes, num } from "../../lib/format";
import { Badge, Button, Modal, TableWrap } from "../ui";
import { CACHE_TYPES, FIT_TEXT } from "./CompareModels";

interface Props {
  path: string;
  context: number;
  cache: string;
  trained: number | null;
  onClose: () => void;
  onChoose: (context: number, cache: string) => void;
}

/** Keep a short list of common sizes, the user's exact setting and the model's trained limit. */
export default function MemoryPlanner({ path, context, cache, trained, onClose, onChoose }: Props) {
  const sizes = useMemo(() => [...new Set([4096, 8192, 16384, 32768, 65536, 131072, context, trained ?? 0])]
    .filter((n) => n > 0 && Number.isSafeInteger(n) && (!trained || n <= trained))
    .sort((a, b) => a - b), [context, trained]);
  const [results, setResults] = useState<Record<string, FitEstimate | null>>({});
  useEffect(() => {
    let live = true;
    setResults({});
    const jobs = sizes.flatMap((size) => CACHE_TYPES.map((type) => ({ size, type })));
    // Each estimate reads the header. Limit concurrent disk reads and stop on close.
    async function checkNext() {
      while (live) {
        const job = jobs.shift();
        if (!job) return;
        const { size, type } = job;
        const estimate = await api.fitEstimate(path, size, type).catch(() => null);
        if (live) setResults((prev) => ({ ...prev, [`${size}/${type}`]: estimate }));
      }
    }
    void checkNext();
    void checkNext();
    return () => { live = false; };
  }, [sizes, path]);

  return (
    <Modal title="Compare contexts and caches" width={740} onClose={onClose}>
      <div className="stack">
        <p className="small muted">
          {trained ? `Showing up to the trained context of ${num(trained)} tokens.` : "Trained context is unknown. Check the model card for its limit."}
          {" "}Each cell estimates total memory with four automatic slots sharing the cache. Choose a cell to update the estimate only. Launch settings stay unchanged.
        </p>
        <TableWrap>
          <table className="gguf-memory-grid" aria-label="Estimated memory by context and cache">
            <thead>
              <tr><th scope="col">Tokens</th>{CACHE_TYPES.map((type) => <th scope="col" key={type}>{type}</th>)}</tr>
            </thead>
            <tbody>
              {sizes.map((size) => (
                <tr key={size}>
                  <th scope="row">{num(size)}</th>
                  {CACHE_TYPES.map((type) => {
                    const fit = results[`${size}/${type}`];
                    return (
                      <td key={type}>
                        {fit ? (
                          <Button variant="ghost" aria-pressed={size === context && type === cache}
                            aria-label={`Use ${num(size)} tokens with ${type}`}
                            aria-describedby={`fit-${size}-${type}`}
                            onClick={() => onChoose(size, type)}>
                            <span id={`fit-${size}-${type}`}>
                              <strong>{bytes(fit.total_bytes)}</strong>
                              <span className="small muted">KV {bytes(fit.kv_cache_bytes)}</span>
                              <Badge tone={fit.verdict === "fits_vram" ? "ok" : fit.verdict === "partial_offload" ? "warn" : "bad"}>{FIT_TEXT[fit.verdict]}</Badge>
                            </span>
                          </Button>
                        ) : <span className="small muted">{fit === null ? "Unavailable" : "Checking…"}</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
        <span role="status" className="small muted">{Object.keys(results).length} of {sizes.length * CACHE_TYPES.length} checked. Cache support depends on the engine.</span>
      </div>
    </Modal>
  );
}
