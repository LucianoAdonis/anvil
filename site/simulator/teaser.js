// The landing page's speed simulator teaser (#simulator in ../index.html): a few machines, one
// engine, a model-size switch. Every number comes from simCell() in sim.js, the app's own
// estimator built for the site, so the teaser always agrees with the full simulator page.
// Without JavaScript (or if sim.js fails to load) the teaser keeps its link to the full page.
import { SIM, fmtRange, simCell } from "./sim.js";

const MACHINES = ["m4-max-40c-128gb", "m4-pro-20c-48gb", "rtx-4090-24", "rtx-3060-12", "strix-halo-128", "cpu-ddr5"];
const MODELS = [
  { id: "8b", label: "8B" },
  { id: "27b", label: "27B" },
  { id: "a3b", label: "35B MoE" },
  { id: "inkling2mini", label: "Inkling 2 Mini" },
  { id: "70b", label: "70B" },
];
// The Spanish landing page (es/) sets lang="es" on <html>; the teaser follows it.
const ES = (document.documentElement.lang || "").slice(0, 2) === "es";
const L = ES
  ? { kind: { measured: "Medido", reported: "Reportado", estimate: "Est." }, cpu: "Sin GPU, solo RAM del sistema", apple: (bw) => `Mac, memoria unificada de ${bw} GB/s`, apu: "PC con memoria compartida", pc: (gb) => `PC, ${gb} GB de VRAM`, nofit: "No cabe", source: "Fuente", one: "una solicitud", approx: "Aproximado: las estimaciones caen dentro de un ±30% para decode.", offload: " * parte del modelo en la RAM del sistema.", dataset: "Datos del", beats: "Tu propio benchmark vale más que cualquier tabla.", locale: "es-CL" }
  : { kind: { measured: "Measured", reported: "Reported", estimate: "Est." }, cpu: "No GPU, system RAM only", apple: (bw) => `Mac, ${bw} GB/s unified memory`, apu: "Shared memory PC", pc: (gb) => `PC, ${gb} GB VRAM`, nofit: "Won't fit", source: "Source", one: "one request", approx: "Approximate: estimates land within about ±30% for decode.", offload: " * part of the model in system RAM.", dataset: "Dataset from", beats: "Your own benchmark beats any table.", locale: "en-GB" };
const KIND = L.kind;

const rowsEl = document.getElementById("sim-mini-rows");
const tabsEl = document.getElementById("sim-mini-tabs");
const sub = document.getElementById("sim-mini-sub");
const foot = document.getElementById("sim-mini-foot");
const machines = MACHINES.map((id) => SIM.machines.find((m) => m.id === id)).filter(Boolean);
const engine = SIM.engines.find((e) => e.id === "llamacpp");

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function shortName(m) {
  // "M4 Max (40-core GPU), 128 GB" reads as "M4 Max, 128 GB" at this size.
  return m.name.replace(/\s*\([^)]*\)/, "");
}

function memo(m) {
  if (m.kind === "cpu") return L.cpu;
  if (m.kind === "apple") return L.apple(m.bw_gbs);
  if (m.kind === "apu") return L.apu;
  return L.pc(m.mem_gb);
}

let current = "a3b";
let items = [];

function build() {
  rowsEl.replaceChildren();
  items = machines.map((m) => {
    const li = el("li");
    const name = el("span", "sim-mini-name", shortName(m));
    name.append(el("small", null, memo(m)));
    const bar = el("span", "sim-mini-bar");
    bar.setAttribute("aria-hidden", "true");
    const fill = el("i");
    bar.append(fill);
    const val = el("span", "sim-mini-val");
    li.append(name, bar, val);
    rowsEl.append(li);
    return { m, fill, val };
  });
}

function render() {
  const model = SIM.models.find((x) => x.id === current);
  const cells = items.map((it) => ({ it, c: simCell(it.m, model, model.quant, engine) }));
  const mids = cells.filter(({ c }) => c.state === "ok" && c.decode).map(({ c }) => (c.decode.low + c.decode.high) / 2);
  const max = Math.max(1, ...mids);
  for (const { it, c } of cells) {
    it.val.replaceChildren();
    if (c.state !== "ok" || !c.decode) {
      it.fill.style.setProperty("--w", "0%");
      it.val.className = "sim-mini-val nofit";
      it.val.textContent = L.nofit;
      it.val.title = c.note;
      continue;
    }
    const mid = (c.decode.low + c.decode.high) / 2;
    it.fill.style.setProperty("--w", `${Math.max(3, (mid / max) * 100).toFixed(1)}%`);
    it.val.className = "sim-mini-val";
    it.val.removeAttribute("title");
    const extra = c.status === "offload" ? "*" : c.status === "raised" ? "†" : "";
    it.val.append(`${fmtRange(c.decode)}${extra} tok/s `);
    const tag = el("span", `sim-tag ${c.decode.kind}`, KIND[c.decode.kind] || c.decode.kind);
    if (c.decode.source && c.decode.source.startsWith("https://")) tag.title = `${L.source}: ${c.decode.source}`;
    it.val.append(tag);
  }
  sub.textContent = `${model.name} (${model.examples}), ${model.quant}, ${L.one}`;
  const offload = cells.some(({ c }) => c.status === "offload");
  const day = new Date(`${SIM.updated}T12:00:00`).toLocaleDateString(L.locale, { year: "numeric", month: "long", day: "numeric" });
  foot.textContent = `${L.approx}${offload ? L.offload : ""} ${L.dataset} ${day}. ${L.beats}`;
}

function tabs() {
  const buttons = MODELS.map((x) => {
    const b = el("button", null, x.label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(x.id === current));
    b.addEventListener("click", () => {
      current = x.id;
      buttons.forEach((o, k) => o.setAttribute("aria-pressed", String(MODELS[k].id === current)));
      render();
    });
    return b;
  });
  tabsEl.replaceChildren(...buttons);
}

if (rowsEl && engine) {
  document.querySelectorAll("[data-sim-count]").forEach((n) => {
    const k = n.getAttribute("data-sim-count");
    const v = { machines: SIM.machines.length, models: SIM.models.length, engines: SIM.engines.length, measured: SIM.measured.length }[k];
    if (v != null) n.textContent = String(v);
  });
  build();
  tabs();
  // Bars grow in once the teaser scrolls into view (instantly for reduced motion: styles.css).
  items.forEach((it) => it.fill.style.setProperty("--w", "0%"));
  const start = () => render();
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((en) => { if (en[0].isIntersecting) { io.disconnect(); start(); } }, { threshold: 0.2 });
    io.observe(rowsEl);
  } else start();
}
