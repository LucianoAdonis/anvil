// The speed simulator page: the web copy of the app's Speed simulator (src/pages/Simulator.tsx).
// Machines as rows, engines as columns, every cell from simCell() in sim.js, which is the app's
// own src/lib/simulator.ts built for the site. Instead of the app's "This PC" row (the web cannot
// read hardware), visitors pick their machine: it is pinned on top and highlighted in its group.
// The choices live in the address bar, so a view can be shared.
import { SIM, estimateDecode, feelTone, fmtRange, fmtTps, simCell, sizeAt } from "./sim.js";
import { h, host, initChrome, longDate, reduceMotion } from "./chrome.js";
import { mountFeel, renderLadder } from "./feel.js";

initChrome();

const GROUPS = [
  { id: "mac", label: "Mac (unified memory)" },
  { id: "pc", label: "PC builds by GPU" },
  { id: "shared", label: "Shared memory PCs" },
  { id: "cpu", label: "CPU only" },
];
const BUDGET_LABEL = { entry: "Entry", mid: "Mid-range", high: "High end", workstation: "Workstation" };
const KIND_LABEL = { measured: "Measured", reported: "Reported", estimate: "Estimate" };
const RUNS_ON = { all: "Everywhere", apple: "Apple Silicon", nvidia: "NVIDIA GPUs on Linux" };

const $ = (id) => document.getElementById(id);
const byId = (list, id) => list.find((x) => x.id === id);

// ---- State, read from and written to the address bar ----
const q = new URLSearchParams(location.search);
const state = {
  model: byId(SIM.models, q.get("model")) ? q.get("model") : "a3b",
  quant: q.get("quant") || "",
  pick: byId(SIM.machines, q.get("machine")) ? q.get("machine") : "",
  platform: ["mac", "pc", "shared", "cpu"].includes(q.get("platform")) ? q.get("platform") : "all",
  minMem: [16, 24, 32, 48, 64, 128].includes(Number(q.get("memory"))) ? Number(q.get("memory")) : 0,
  budget: Object.keys(BUDGET_LABEL).includes(q.get("budget")) ? q.get("budget") : "all",
  onlyRuns: q.get("runs") === "1",
  hidden: new Set((q.get("hide") || "").split(",").filter((id) => byId(SIM.engines, id))),
};
const model = () => byId(SIM.models, state.model) || SIM.models[0];
if (!model().quants.includes(state.quant)) state.quant = model().quant;

function saveUrl() {
  const p = new URLSearchParams();
  if (state.model !== "a3b") p.set("model", state.model);
  if (state.quant !== model().quant) p.set("quant", state.quant);
  if (state.pick) p.set("machine", state.pick);
  if (state.platform !== "all") p.set("platform", state.platform);
  if (state.minMem) p.set("memory", String(state.minMem));
  if (state.budget !== "all") p.set("budget", state.budget);
  if (state.onlyRuns) p.set("runs", "1");
  if (state.hidden.size) p.set("hide", [...state.hidden].join(","));
  const s = p.toString();
  history.replaceState(null, "", `${location.pathname}${s ? `?${s}` : ""}${location.hash}`);
}

// ---- Controls ----
const fModel = $("f-model");
const fQuant = $("f-quant");
const fPick = $("f-pick");
const fPlatform = $("f-platform");
const fMemory = $("f-memory");
const fBudget = $("f-budget");
const fRuns = $("f-runs");
const fEngines = $("f-engines");

fModel.replaceChildren(...SIM.models.map((m) => h("option", { value: m.id }, `${m.name} (${m.examples})`)));
fPick.append(...GROUPS.map((g) => h("optgroup", { label: g.label },
  SIM.machines.filter((m) => m.platform === g.id).map((m) => h("option", { value: m.id }, m.name)))));
fEngines.replaceChildren(...SIM.engines.map((e) => {
  const input = h("input", { type: "checkbox", value: e.id });
  input.addEventListener("change", () => {
    if (input.checked) state.hidden.delete(e.id); else state.hidden.add(e.id);
    update();
  });
  return h("label", { class: "sim-chip", title: e.basis }, input, h("span", {}, e.label));
}));

function syncControls() {
  fModel.value = state.model;
  fQuant.replaceChildren(...model().quants.map((x) => h("option", { value: x }, x)));
  fQuant.value = state.quant;
  fQuant.disabled = model().quants.length === 1;
  fPick.value = state.pick;
  fPlatform.value = state.platform;
  fMemory.value = String(state.minMem);
  fBudget.value = state.budget;
  fRuns.checked = state.onlyRuns;
  fEngines.querySelectorAll("input").forEach((i) => { i.checked = !state.hidden.has(i.value); });
}

$("sim-controls").addEventListener("submit", (e) => e.preventDefault());
fModel.addEventListener("change", () => {
  state.model = fModel.value;
  if (!model().quants.includes(state.quant)) state.quant = model().quant;
  update();
});
fQuant.addEventListener("change", () => { state.quant = fQuant.value; update(); });
fPick.addEventListener("change", () => { state.pick = fPick.value; update(); });
fPlatform.addEventListener("change", () => { state.platform = fPlatform.value; update(); });
fMemory.addEventListener("change", () => { state.minMem = Number(fMemory.value); update(); });
fBudget.addEventListener("change", () => { state.budget = fBudget.value; update(); });
fRuns.addEventListener("change", () => { state.onlyRuns = fRuns.checked; update(); });

// ---- Cells ----
function tag(v) {
  const label = KIND_LABEL[v.kind] || v.kind;
  const title = [v.test, v.note].filter(Boolean).join(". ");
  if ((v.kind === "measured" || v.kind === "reported") && v.source) {
    if (v.source.startsWith("https://")) {
      return h("a", { class: `sim-tag ${v.kind}`, href: v.source, rel: "noopener", title: `${label}: ${host(v.source)}${title ? `. ${title}` : ""}`, "aria-label": `${label}, source: ${host(v.source)}` }, label);
    }
    return h("span", { class: `sim-tag ${v.kind}`, title: `${v.source}${title ? `. ${title}` : ""}` }, label);
  }
  return h("span", { class: `sim-tag ${v.kind}`, title: title || null }, v.kind === "estimate" ? "Est." : label);
}

function cell(c) {
  if (c.state === "not_applicable") return h("td", { class: "sim-cell na", title: c.note }, h("span", { class: "sim-na" }, "n/a"));
  if (c.state === "no_data") return h("td", { class: "sim-cell na", title: c.note }, h("span", { class: "sim-na" }, "No data"));
  if (c.state === "no_fit" || !c.decode) {
    const gb = /about (\d+) GB/.exec(c.note);
    return h("td", { class: "sim-cell nofit", title: c.note },
      h("span", { class: "sim-nofit" }, "Won't fit"),
      gb ? h("span", { class: "sim-read" }, `needs ${gb[1]} GB`) : "");
  }
  const mid = (c.decode.low + c.decode.high) / 2;
  const mark = c.status === "raised" ? "†" : c.status === "offload" ? "*" : "";
  const markTitle = c.status === "raised" ? "Needs the raised macOS GPU memory limit"
    : c.status === "offload" ? `About ${Math.round(c.cpuShare * 100)}% of the model runs from system RAM` : null;
  let read = "read n/a";
  if (c.prefill) {
    read = `read ${fmtRange(c.prefill)}`;
    if (c.prefill.kind !== c.decode.kind) read += c.prefill.kind === "estimate" ? " (est.)" : ` (${KIND_LABEL[c.prefill.kind].toLowerCase()})`;
  }
  return h("td", { class: `sim-cell ${c.decode.kind}`, title: c.note || null },
    h("span", { class: "sim-decode" },
      h("span", { class: `dot ${feelTone(mid)}`, "aria-hidden": "true" }),
      fmtRange(c.decode),
      mark ? h("sup", { class: "sim-mark", title: markTitle, "aria-label": markTitle }, mark) : ""),
    h("span", { class: "sim-read" }, read),
    h("span", { class: "sim-tagline" }, tag(c.decode),
      c.status === "offload" ? h("span", { class: "sim-share" }, `${Math.round(c.cpuShare * 100)}% in RAM`) : ""));
}

function memLabel(m) {
  if (m.kind === "cpu") return `${m.ram_gb ? `${m.ram_gb} GB RAM` : "System RAM"}`;
  if (m.kind === "apple") return `${m.mem_gb} GB unified`;
  if (m.kind === "apu") return `${m.mem_gb} GB GPU share`;
  return `${m.mem_gb} GB VRAM`;
}

function machineHead(m, pinned) {
  const meta = [memLabel(m), m.bw_gbs ? `${m.bw_gbs} GB/s` : null, BUDGET_LABEL[m.budget]].filter(Boolean).join(" · ");
  return h("th", { scope: "row", class: "sim-machine" },
    h("span", { class: "sim-machine-name" }, m.name),
    h("span", { class: "sim-machine-meta" }, meta),
    m.note ? h("details", { class: "sim-mnote" }, h("summary", {}, "Note"), h("p", {}, m.note)) : "",
    pinned ? h("button", { type: "button", class: "sim-link sim-unpin", onclick: () => { state.pick = ""; update(); } }, "Clear pick") : "");
}

function machineMem(m) {
  return m.kind === "cpu" ? m.ram_gb : m.mem_gb;
}

// ---- The table ----
const table = $("sim-table");
const caption = $("sim-caption");

function rowsFor() {
  const mod = model();
  return SIM.machines.filter((m) => {
    if (state.platform !== "all" && m.platform !== state.platform) return false;
    if (state.budget !== "all" && m.budget !== state.budget) return false;
    if (state.minMem && machineMem(m) < state.minMem) return false;
    if (state.onlyRuns && estimateDecode(m, mod, state.quant).status === "no_fit") return false;
    return true;
  });
}

function renderTable() {
  const mod = model();
  const rows = rowsFor();
  const picked = state.pick ? byId(SIM.machines, state.pick) : null;
  const visible = picked ? [...rows, picked] : rows;
  // Engines that apply to no visible row (MLX on a PC-only view) drop out on their own.
  const engines = SIM.engines.filter((e) => !state.hidden.has(e.id)
    && visible.some((m) => simCell(m, mod, state.quant, e).state !== "not_applicable"));
  const span = engines.length + 1;

  const head = h("tr", {}, h("th", { scope: "col", class: "sim-corner" }, "Machine"),
    engines.map((e) => h("th", { scope: "col", class: "sim-engine", title: e.basis }, e.label)));

  const body = [];
  const group = (label, extra) => body.push(h("tr", { class: `sim-group${extra ? ` ${extra}` : ""}` }, h("th", { scope: "colgroup", colspan: span }, h("span", {}, label))));
  const row = (m, cls, pinned) => body.push(h("tr", { class: cls }, machineHead(m, pinned), engines.map((e) => cell(simCell(m, mod, state.quant, e)))));

  if (picked) {
    group("Your pick", "sim-group-pick");
    row(picked, "sim-pick-row", true);
  }
  for (const g of GROUPS) {
    const inGroup = rows.filter((m) => m.platform === g.id);
    if (!inGroup.length) continue;
    group(g.label);
    inGroup.forEach((m) => row(m, m.id === state.pick ? "sim-match" : null, false));
  }
  if (!rows.length) body.push(h("tr", {}, h("td", { colspan: span, class: "sim-empty" }, "No machine matches these filters.")));
  if (!engines.length) {
    table.replaceChildren(caption, h("tbody", {}, h("tr", {}, h("td", { class: "sim-empty" }, "Every engine column is hidden. Turn one back on above."))));
  } else {
    table.replaceChildren(caption, h("thead", {}, head), h("tbody", {}, body));
  }
  $("sim-count").textContent = `Showing ${rows.length} of ${SIM.machines.length} machines and ${engines.length} of ${SIM.engines.length} engines. Hover or tap a tag for its source.`;
}
// ---- Summary and the picked machine ----
function renderSummary() {
  const mod = model();
  const size = sizeAt(mod, state.quant);
  const qd = byId(SIM.quants, state.quant);
  const chip = (text, cls) => h("span", { class: `sim-badge${cls ? ` ${cls}` : ""}` }, text);
  $("sim-summary").replaceChildren(
    h("strong", {}, mod.name),
    h("span", { class: "muted" }, mod.examples),
    chip(state.quant, "mono"),
    chip(`${size.gb.toFixed(1)} GB file`),
    chip(`about ${Math.round(size.gb + mod.kv_gb)} GB with an 8K context`),
    mod.moe ? chip(`${mod.active_b}B active of ${mod.total_b}B`) : "",
    qd ? h("span", { class: `sim-badge ${qd.tone}` }, h("span", { class: `dot ${qd.tone}`, "aria-hidden": "true" }), qd.label) : "",
    h("a", { href: "#quality", class: "sim-jump" }, "Quality by quant"),
    h("a", { href: "#feel", class: "sim-jump" }, "What does tok/s feel like?"),
  );
}

// When the picked machine cannot hold the model, offer what does fit, one click each: the
// largest quant of the same model that fits, then the largest other models that fit. Quants the
// quality ladder calls a large drop or unreliable are never offered.
const fits = (m, mod, quant) => SIM.engines.some((e) => { const c = simCell(m, mod, quant, e); return c.state === "ok" && c.decode; });
function fittingAlternatives(m, mod) {
  const usable = (x) => (byId(SIM.quants, x) || {}).tone !== "bad";
  const best = (md) => md.quants.filter((x) => usable(x) && fits(m, md, x)).sort((a, b) => sizeAt(md, b).gb - sizeAt(md, a).gb)[0];
  const out = [];
  const same = best(mod);
  if (same) out.push({ model: mod.id, quant: same, label: `Use ${same} (${(byId(SIM.quants, same) || {}).label || "smaller"})` });
  SIM.models.filter((md) => md.id !== mod.id)
    .map((md) => ({ md, quant: best(md) }))
    .filter((x) => x.quant)
    .sort((a, b) => sizeAt(b.md, b.quant).gb - sizeAt(a.md, a.quant).gb)
    .slice(0, same ? 2 : 3)
    .forEach(({ md, quant }) => out.push({ model: md.id, quant, label: `Try ${md.name}, ${quant}` }));
  return out;
}

let setFeel = () => {};

function renderPick() {
  const card = $("sim-pick-card");
  const m = state.pick ? byId(SIM.machines, state.pick) : null;
  if (!m) { card.hidden = true; card.replaceChildren(); return; }
  const mod = model();
  const cells = SIM.engines.map((e) => ({ e, c: simCell(m, mod, state.quant, e) })).filter(({ c }) => c.state === "ok" && c.decode);
  const base = cells.find(({ e }) => e.id === "llamacpp") || cells[0];
  const mid = (v) => (v.low + v.high) / 2;
  let lines;
  let feelArgs = null;
  if (!base) {
    const c = simCell(m, mod, state.quant, SIM.engines[0]);
    const alts = fittingAlternatives(m, mod);
    lines = [
      h("p", { class: "sim-pick-big" }, h("span", { class: "sim-nofit" }, "Won't fit."), ` ${c.note}.`),
      alts.length
        ? h("div", { class: "sim-alts" }, h("p", { class: "fine" }, "These fit on this machine:"),
          h("div", { class: "sim-alts-row" }, alts.map((a) => h("button", { type: "button", class: "btn small", onclick: () => {
            state.model = a.model; state.quant = a.quant; update();
          } }, a.label))))
        : h("p", { class: "fine" }, "Nothing in this dataset fits on this machine. Try another machine."),
    ];
  } else {
    const best = cells.reduce((a, b) => (mid(b.c.decode) > mid(a.c.decode) ? b : a));
    const d = base.c.decode;
    const kind = d.kind === "estimate" ? "estimate" : KIND_LABEL[d.kind].toLowerCase();
    const where = base.c.status === "raised" ? " after raising the macOS GPU limit" : base.c.status === "offload" ? `, with about ${Math.round(base.c.cpuShare * 100)}% of the model in system RAM` : "";
    lines = [
      h("p", { class: "sim-pick-big" },
        h("span", { class: `dot ${feelTone(mid(d))}`, "aria-hidden": "true" }),
        h("strong", { class: "tnum" }, `${fmtRange(d)} tok/s`), ` writing with ${base.e.label} (${kind})${where}`,
        base.c.prefill ? `, reading prompts at ${fmtRange(base.c.prefill)} tok/s.` : "."),
      best.e.id !== base.e.id
        ? h("p", { class: "fine" }, `Fastest column here: ${best.e.label}, ${fmtRange(best.c.decode)} tok/s. Engine columns carry the widest ranges.`)
        : "",
    ];
    feelArgs = [mid(d), base.c.prefill ? mid(base.c.prefill) : null];
  }
  card.hidden = false;
  card.replaceChildren(
    h("div", { class: "sim-pick-copy" },
      h("p", { class: "sim-eyebrow" }, `${mod.name}, ${state.quant}, on ${m.name}`),
      ...lines),
    h("div", { class: "sim-pick-actions" },
      feelArgs ? h("button", { type: "button", class: "btn small", onclick: () => {
        setFeel(feelArgs[0], feelArgs[1]);
        $("feel").scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
      } }, "Feel this speed") : "",
      h("a", { class: "btn primary small", href: "../#download" }, "Get your real numbers: download Anvil")),
  );
}

// ---- Method section: engines and sources, from the dataset ----
function renderMethod() {
  const range = (f, r) => (f == null || r == null ? "no data" : r[0] === r[1] ? `x${f}` : `x${f} (${r[0]} to ${r[1]})`);
  $("sim-engine-table").tBodies[0].replaceChildren(...SIM.engines.map((e) => h("tr", {},
    h("th", { scope: "row" }, e.label),
    h("td", { class: "tnum" }, range(e.dense, e.dense_range)),
    h("td", { class: "tnum" }, range(e.moe, e.moe_range)),
    h("td", {}, RUNS_ON[e.platforms] || e.platforms),
    h("td", { class: "sim-evidence" }, e.basis, e.sources.length ? " " : "",
      e.sources.map((s, i) => [i ? ", " : "", h("a", { href: s, rel: "noopener" }, host(s))])))));

  const anchors = [...new Set(SIM.machines.map((m) => m.anchor_src))];
  const label = (u) => {
    const d = /discussions\/(\d+)/.exec(u);
    if (d) return `llama.cpp scoreboard #${d[1]}`;
    return u.replace(/^https:\/\/(www\.)?github\.com\//, "").replace(/^https:\/\//, "");
  };
  const measuredSources = new Set(SIM.measured.map((c) => c.source));
  $("sim-sources").replaceChildren(
    h("li", {}, h("strong", {}, "Speed anchors: "), anchors.map((u, i) => [i ? ", " : "", h("a", { href: u, rel: "noopener" }, label(u))]), "."),
    h("li", {}, h("strong", {}, `${SIM.measured.length} measured cells`), ` from ${measuredSources.size} sources. Each one links its source from its tag in the table; the few from earlier project research say so instead of linking.`),
    h("li", {}, h("strong", {}, "The full method, error bars and checks: "), h("a", { href: "https://github.com/LucianoAdonis/anvil/blob/main/docs/SIMULATOR.md" }, "docs/SIMULATOR.md"), "."),
    h("li", {}, h("strong", {}, "The data: "), h("a", { href: "simulator.json", download: "anvil-simulator.json" }, "simulator.json"), ` (dataset from ${longDate(SIM.updated)}), generated by `,
      h("a", { href: "https://github.com/LucianoAdonis/anvil/blob/main/scripts/simulator-data.py" }, "scripts/simulator-data.py"), ". The estimator is ",
      h("a", { href: "https://github.com/LucianoAdonis/anvil/blob/main/src/lib/simulator.ts" }, "src/lib/simulator.ts"), ", the same code the app runs."),
  );
}

// ---- Wiring ----
function update() {
  syncControls();
  renderSummary();
  renderPick();
  renderTable();
  renderLadder($("sim-quality"), model(), state.quant, (quant) => { state.quant = quant; update(); });
  saveUrl();
}

function init() {
  const date = longDate(SIM.updated);
  for (const id of ["sim-updated", "sim-updated-2"]) { const t = $(id); t.dateTime = SIM.updated; t.textContent = date; }
  // The dataset's label leads with "Approximate.": that first sentence is the one to see.
  const cut = SIM.label.indexOf(". ");
  $("sim-label").replaceChildren(...(cut > 0 ? [h("strong", {}, SIM.label.slice(0, cut + 1)), SIM.label.slice(cut + 1)] : [SIM.label]));
  document.querySelectorAll("[data-count=machines]").forEach((el) => { el.textContent = String(SIM.machines.length); });
  document.querySelectorAll("[data-count=measured]").forEach((el) => { el.textContent = String(SIM.measured.length); });
  setFeel = mountFeel($("sim-feel"));
  renderMethod();
  update();
}

init();
