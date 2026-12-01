// "What does tok/s feel like?" and the quant quality ladder: the web versions of
// src/components/simulator/SpeedFeel.tsx and QuantLadder.tsx. Bands, waits, quants and sources all
// come from the dataset inside sim.js; only the layout lives here.
import { SIM, feelBand, feelTone, fmtDuration, fmtTps, secondsFor, sizeAt } from "./sim.js";
import { h, host } from "./chrome.js";

// Sliders move on a log scale so 2 tok/s and 200 tok/s are both easy to reach (same as the app).
const DECODE = { min: 1, max: 400 };
const PREFILL = { min: 20, max: 20000 };
const toSlider = (v, r) => Math.round((Math.log(Math.min(r.max, Math.max(r.min, v)) / r.min) / Math.log(r.max / r.min)) * 1000);
function fromSlider(s, r) {
  const v = r.min * (r.max / r.min) ** (s / 1000);
  return v >= 100 ? Math.round(v / 5) * 5 : v >= 10 ? Math.round(v) : Math.round(v * 10) / 10;
}

const SAMPLE =
  "KV cache quantization stores the attention keys and values at lower precision. At q8_0 the quality loss is hard to measure and the cache takes about half the memory, so a longer context fits in the same VRAM. At q4_0 the savings double, but long documents can suffer on some models, so test it on your own work before you keep it.";

const TONE_LABEL = { ok: "ok", warn: "warn", bad: "bad" };

/** Builds the speed guide into `root` and returns set(decode, prefill) to move its sliders. */
export function mountFeel(root) {
  let decode = 30;
  let prefill = 1000;

  const slider = (label, range, get, set) => {
    const value = h("span", { class: "feel-value" });
    const input = h("input", { type: "range", min: 0, max: 1000, "aria-label": label });
    input.addEventListener("input", () => { set(fromSlider(Number(input.value), range)); update(); });
    const sync = () => {
      input.value = String(toSlider(get(), range));
      value.textContent = `${fmtTps(get())} tok/s`;
      input.setAttribute("aria-valuetext", `${fmtTps(get())} tokens per second`);
      input.style.setProperty("--fill", `${input.value / 10}%`);
    };
    const el = h("label", { class: "feel-slider" }, h("span", { class: "feel-slider-head" }, h("span", {}, label.split(",")[0]), value), input);
    return { el, sync };
  };
  const dSl = slider("Writing speed (decode), tokens per second", DECODE, () => decode, (v) => { decode = v; });
  const pSl = slider("Reading speed (prefill), tokens per second", PREFILL, () => prefill, (v) => { prefill = v; });

  const badge = h("span", { class: "sim-badge" });
  const bandText = h("span", {});
  const reading = h("p", { class: "fine" });
  const replyRows = SIM.feel.replies.map((r) => ({ r, cell: h("td", { class: "tnum" }) }));
  const promptRows = SIM.feel.prompts.map((p) => ({ p, cell: h("td", { class: "tnum" }) }));
  const total = h("span", {});

  const replies = h("table", { class: "sim-plain feel-table", "aria-label": "Time to write an answer" },
    h("thead", {}, h("tr", {}, h("th", {}, "Writing"), h("th", { class: "tnum" }, "Tokens"), h("th", { class: "tnum" }, "Takes"))),
    h("tbody", {}, replyRows.map(({ r, cell }) => h("tr", {}, h("td", {}, r.label), h("td", { class: "tnum" }, r.tokens.toLocaleString("en-US")), cell))));
  const prompts = h("table", { class: "sim-plain feel-table", "aria-label": "Wait before the first token" },
    h("thead", {}, h("tr", {}, h("th", {}, "Reading the prompt first"), h("th", { class: "tnum" }, "Wait"))),
    h("tbody", {}, promptRows.map(({ p, cell }) => h("tr", {}, h("td", {}, p.label), cell))));

  // Streams sample text at the chosen speed (about 4 characters per token), only when asked.
  const demoText = h("p", { class: "feel-demo-text", "aria-live": "off" });
  const playBtn = h("button", { type: "button", class: "btn small" });
  let timer = 0;
  let running = false;
  const idle = () => { demoText.replaceChildren(h("span", { class: "muted" }, "Press play to watch an answer arrive at this speed.")); };
  const stop = () => { running = false; window.clearTimeout(timer); syncPlay(); };
  const syncPlay = () => { playBtn.textContent = running ? "Stop" : `Play at ${fmtTps(decode)} tok/s`; playBtn.setAttribute("aria-pressed", String(running)); };
  playBtn.addEventListener("click", () => {
    if (running) { stop(); return; }
    running = true;
    syncPlay();
    const start = performance.now();
    const tick = () => {
      const n = Math.min(SAMPLE.length, Math.floor(((performance.now() - start) / 1000) * decode * 4));
      demoText.replaceChildren(SAMPLE.slice(0, n), h("span", { class: "feel-caret", "aria-hidden": "true" }));
      if (n >= SAMPLE.length) { stop(); demoText.replaceChildren(SAMPLE); return; }
      timer = window.setTimeout(tick, 40);
    };
    tick();
  });
  idle();

  root.replaceChildren(
    h("div", { class: "feel-controls" }, dSl.el, pSl.el),
    h("div", { class: "feel-verdict" }, badge, bandText),
    reading,
    h("div", { class: "feel-grid" }, h("div", { class: "sim-scroll" }, replies), h("div", { class: "sim-scroll" }, prompts)),
    h("p", { class: "fine" }, total, " Long prompts read slower than short ones (often half the speed at 64K), and decode slows as the context fills, so long-context waits run longer than shown. Thinking models also write hidden reasoning before the answer."),
    h("div", { class: "feel-demo" },
      h("div", { class: "feel-demo-head" }, playBtn, h("span", { class: "fine" }, "About 75 words. Shows how fast text appears, not real model output.")),
      demoText),
  );

  function update() {
    dSl.sync();
    pSl.sync();
    const band = feelBand(decode);
    const tone = TONE_LABEL[feelTone(decode)];
    badge.className = `sim-badge ${tone}`;
    badge.replaceChildren(h("span", { class: `dot ${tone}`, "aria-hidden": "true" }), band.label);
    bandText.textContent = band.text;
    const [lo, hi] = SIM.feel.reading_tps;
    const vs = decode < lo ? "Slower than a person reads." : decode <= hi ? "About the speed a person reads." : `About ${fmtTps(decode / ((lo + hi) / 2))}x faster than a person reads.`;
    reading.textContent = `${vs} ${SIM.feel.reading_note}`;
    replyRows.forEach(({ r, cell }) => { cell.textContent = fmtDuration(secondsFor(r.tokens, decode)); });
    promptRows.forEach(({ p, cell }) => { cell.textContent = fmtDuration(secondsFor(p.tokens, prefill)); });
    total.textContent = `A 16K prompt and a 1,000-token answer: about ${fmtDuration(secondsFor(16384, prefill) + secondsFor(1000, decode))} in all.`;
    if (!running) syncPlay();
  }
  update();

  return (d, p) => {
    if (d > 0) decode = Math.round(d * 10) / 10;
    if (p > 0) prefill = Math.round(p);
    if (running) stop();
    idle();
    update();
  };
}

function pctOfFull(mmlu) {
  if (mmlu == null) return "n/a";
  // A quant can score a hair above full precision (test noise): show that as 100%.
  return `${Math.min(100, Math.round((mmlu / SIM.quality.baseline_mmlu) * 1000) / 10)}%`;
}

/** The quality ladder for `model`, with `quant` marked; onPick(quant) for the pickable rows. */
export function renderLadder(root, model, quant, onPick) {
  const native = model.quants.length === 1;
  const rows = native ? SIM.quants.filter((q) => q.id !== "MXFP4") : SIM.quants.filter((q) => model.quants.includes(q.id));
  const head = h("tr", {},
    h("th", {}, "Quant"),
    h("th", { class: "tnum" }, "Bits per weight"),
    h("th", { class: "tnum" }, native ? "File" : `${model.name} file`),
    h("th", {}, "What you get"),
    h("th", { class: "tnum", title: "Median KL divergence from full precision, Mistral 7B. Lower is closer." }, "Drift (KLD)"),
    h("th", { class: "tnum", title: "How often the most likely next token changes, Mistral 7B" }, "Top token changes"),
    h("th", { class: "tnum", title: "MMLU as a share of full precision, Gemma 3 27B, Unsloth quants" }, "MMLU kept"));
  const body = rows.map((q) => {
    const sel = q.id === quant;
    const pickable = !native && model.quants.includes(q.id);
    return h("tr", { class: sel ? "selected" : null, "aria-current": sel ? "true" : null },
      h("td", {}, pickable
        ? h("button", { type: "button", class: "sim-link mono", "aria-label": `Use ${q.id}`, "aria-pressed": String(sel), onclick: () => onPick(q.id) }, q.id)
        : h("span", { class: "mono" }, q.id)),
      h("td", { class: "tnum" }, q.bpw.toFixed(2)),
      h("td", { class: "tnum" }, native ? "" : `${sizeAt(model, q.id).gb.toFixed(1)} GB`),
      h("td", { class: "ladder-what" }, h("span", { class: `sim-badge ${q.tone}` }, h("span", { class: `dot ${q.tone}`, "aria-hidden": "true" }), q.label), h("span", { class: "fine" }, q.text)),
      h("td", { class: "tnum" }, q.kld != null ? q.kld.toFixed(4) : "n/a"),
      h("td", { class: "tnum" }, q.top_diff != null ? `${q.top_diff.toFixed(1)}%` : "n/a"),
      h("td", { class: "tnum" }, pctOfFull(q.mmlu)));
  });
  root.replaceChildren(
    native ? h("p", { class: "fine sim-native" }, `${model.name} ships in one format (${model.quant}), so there is nothing to choose. The ladder below is for other models.`) : "",
    h("div", { class: "sim-scroll card sim-ladder-card" }, h("table", { class: "sim-plain quant-ladder" }, h("thead", {}, head), h("tbody", {}, body))),
    h("div", { class: "sim-ladder-notes" },
      h("div", {},
        h("p", { class: "fine" }, SIM.quality.note),
        h("ul", { class: "ticks dim" }, SIM.quality.rules.map((r) => h("li", {}, r)))),
      h("ul", { class: "sim-sources", "aria-label": "Quality sources" },
        SIM.quality.sources.map((s) => h("li", {}, `${s.text} `, h("a", { href: s.url, rel: "noopener" }, host(s.url)))))),
  );
}
