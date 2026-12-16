// "What does tok/s feel like?": turns a decode and a prefill speed into waits a person knows,
// with sliders. Bands and examples come from data/simulator.json (feel). docs/SIMULATOR.md.
import { num } from "../../lib/format";
import { useEffect, useRef, useState } from "react";
import { SIM, feelBand, feelTone, fmtDuration, fmtTps, secondsFor } from "../../lib/simulator";
import { Badge, Button } from "../ui";

// Sliders move on a log scale so 2 tok/s and 200 tok/s are both easy to reach.
const DECODE = { min: 1, max: 400 };
const PREFILL = { min: 20, max: 20000 };

function toSlider(v: number, r: { min: number; max: number }): number {
  const c = Math.min(r.max, Math.max(r.min, v));
  return Math.round((Math.log(c / r.min) / Math.log(r.max / r.min)) * 1000);
}

function fromSlider(s: number, r: { min: number; max: number }): number {
  const v = r.min * (r.max / r.min) ** (s / 1000);
  return v >= 100 ? Math.round(v / 5) * 5 : v >= 10 ? Math.round(v) : Math.round(v * 10) / 10;
}

const SAMPLE =
  "KV cache quantization stores the attention keys and values at lower precision. At q8_0 the quality loss is hard to measure and the cache takes about half the memory, so a longer context fits in the same VRAM. At q4_0 the savings double, but long documents can suffer on some models, so test it on your own work before you keep it.";

/** Streams sample text at the chosen speed (about 4 characters per token) when asked to. */
function StreamDemo({ tps }: { tps: number }) {
  const [shown, setShown] = useState(0);
  const [running, setRunning] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (!running) return;
    const start = performance.now();
    const charsPerSec = tps * 4;
    const tick = () => {
      const n = Math.min(SAMPLE.length, Math.floor(((performance.now() - start) / 1000) * charsPerSec));
      setShown(n);
      if (n >= SAMPLE.length) {
        setRunning(false);
        return;
      }
      timer.current = window.setTimeout(tick, 40);
    };
    tick();
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    };
  }, [running, tps]);

  return (
    <div className="feel-demo">
      <div className="row">
        <Button size="sm" variant="secondary" icon={running ? "stop" : "play"} onClick={() => { setShown(0); setRunning((r) => !r); }}>
          {running ? "Stop" : `Play at ${fmtTps(tps)} tok/s`}
        </Button>
        <span className="small subtle">About 75 words. Shows how fast text appears, not real model output.</span>
      </div>
      <p className="feel-demo-text" aria-live="off">
        {SAMPLE.slice(0, shown)}
        {running && <span className="feel-caret" aria-hidden="true" />}
        {!running && shown === 0 && <span className="subtle">Press play to watch an answer arrive at this speed.</span>}
      </p>
    </div>
  );
}

export function SpeedFeel({ decode: initialDecode = 30, prefill: initialPrefill = 1000 }: { decode?: number; prefill?: number | null }) {
  const [decode, setDecode] = useState(initialDecode);
  const [prefill, setPrefill] = useState(initialPrefill ?? 1000);
  useEffect(() => setDecode(initialDecode), [initialDecode]);
  useEffect(() => { if (initialPrefill != null) setPrefill(initialPrefill); }, [initialPrefill]);

  const band = feelBand(decode);
  const [readLo, readHi] = SIM.feel.reading_tps;
  const reading =
    decode < readLo ? "Slower than a person reads." :
    decode <= readHi ? "About the speed a person reads." :
    `About ${fmtTps(decode / ((readLo + readHi) / 2))}x faster than a person reads.`;

  return (
    <div className="speed-feel">
      <div className="feel-controls">
        <label className="feel-slider">
          <span className="feel-slider-head">
            <span>Writing speed (decode)</span>
            <span className="feel-value num">{fmtTps(decode)} tok/s</span>
          </span>
          <input type="range" min={0} max={1000} value={toSlider(decode, DECODE)} aria-label="Decode speed, tokens per second" aria-valuetext={`${fmtTps(decode)} tokens per second`}
            onChange={(e) => setDecode(fromSlider(Number(e.target.value), DECODE))} />
        </label>
        <label className="feel-slider">
          <span className="feel-slider-head">
            <span>Reading speed (prefill)</span>
            <span className="feel-value num">{fmtTps(prefill)} tok/s</span>
          </span>
          <input type="range" min={0} max={1000} value={toSlider(prefill, PREFILL)} aria-label="Prefill speed, tokens per second" aria-valuetext={`${fmtTps(prefill)} tokens per second`}
            onChange={(e) => setPrefill(fromSlider(Number(e.target.value), PREFILL))} />
        </label>
      </div>

      <div className="feel-verdict">
        <Badge tone={feelTone(decode)} dot>{band.label}</Badge>
        <span>{band.text}</span>
      </div>
      <p className="small muted">{reading} {SIM.feel.reading_note}</p>

      <div className="feel-grid">
        <table aria-label="Time to write an answer">
          <thead><tr><th>Writing</th><th className="num">Tokens</th><th className="num">Takes</th></tr></thead>
          <tbody>
            {SIM.feel.replies.map((r) => (
              <tr key={r.tokens}>
                <td>{r.label}</td>
                <td className="num">{num(r.tokens)}</td>
                <td className="num">{fmtDuration(secondsFor(r.tokens, decode))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table aria-label="Wait before the first token">
          <thead><tr><th>Reading the prompt first</th><th className="num">Wait</th></tr></thead>
          <tbody>
            {SIM.feel.prompts.map((p) => (
              <tr key={p.tokens}>
                <td>{p.label}</td>
                <td className="num">{fmtDuration(secondsFor(p.tokens, prefill))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small subtle">
        A 16K prompt and a 1,000-token answer: about {fmtDuration(secondsFor(16384, prefill) + secondsFor(1000, decode))} in all.
        Long prompts read slower than short ones (often half the speed at 64K), and decode slows as the context fills, so long-context waits run longer than shown. Thinking models also write hidden reasoning before the answer.
      </p>
      <StreamDemo tps={decode} />
    </div>
  );
}
