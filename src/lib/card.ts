// The flip card: one benchmark result, or up to five, on the front, the machine it ran on behind it.
//
// A card travels as a link, https://anvil.neorgon.com/card/#m=...&t=..., and everything on it is
// in the part after the "#". Browsers never send that part to a server, so a card needs no upload
// and nobody but the people holding the link can read it. The app and the web page share this
// file (vite.card.config.ts), so both draw the same card from the same link.
//
// The web page reads links anyone can write: decodeCard accepts only known fields, bounded text
// and sane numbers.

export const CARD_PAGE = "https://anvil.neorgon.com/card/";
/** The card alone, for a frame on another page. */
export const CARD_EMBED = `${CARD_PAGE}embed/`;

/** Time-weighted GPU readings for the sampled part of a benchmark, never machine power. */
export interface CardPower {
  meanW: number;
  seconds: number;
  partial: boolean;
}

interface RunDetails {
  power?: CardPower;
  slots?: number;
}

/** One line of a card that shows several results. */
export interface CardRow extends RunDetails {
  /** The name on the line: the engine, or the model when the lines are different models. */
  label: string;
  /** The rest of what ran, in small: engine version, quant. */
  detail: string | null;
  tps: number;
  noisy: boolean;
}

export const LOOKS = ["graphite", "paper", "steel", "copper"] as const;
export type Look = (typeof LOOKS)[number];
/** How several results are laid out: bars to scale, or large figures in a list. */
export const LAYOUTS = ["bars", "list"] as const;
export type Layout = (typeof LAYOUTS)[number];

/** Most results on one card: more would be too small to read on a phone. */
export const MAX_ROWS = 5;

export interface Card extends RunDetails {
  /** The model, or the card's title when it shows several results. */
  model: string;
  quant: string | null;
  /** Decode speed of one request, tokens per second (the fastest line of several). */
  tps: number;
  /** Seconds to the first token. */
  ttft: number | null;
  /** Prompt reading speed, tokens per second. */
  prefill: number | null;
  /** Context per request in tokens, only when the engine reported it. */
  context: number | null;
  /** Engine and version as people read it: "LM Studio 0.3.31". */
  engine: string;
  suite: string;
  /** "off", "on", "mixed" or "default". */
  thinking: string;
  noisy: boolean;
  /** The calendar day of the run (the latest of several), YYYY-MM-DD. */
  day: string;
  /** The first day, when several results span more than one. */
  since: string | null;
  /** "RTX 5090", "2x RTX 3090", "Apple M4 Max", or the CPU's name without a GPU. */
  machine: string;
  vramGb: number | null;
  /** Null when its owner left it off the card. */
  ramGb: number | null;
  unified: boolean;
  /** Null when the machine line already names the chip. */
  cpu: string | null;
  os: string;
  /** Whose machine it is, only if they typed a name. */
  owner: string | null;
  /** Two to five results, fastest first; empty for a card about one result. */
  rows: CardRow[];
  layout: Layout;
  look: Look;
  /** Draw the token lines (cards about one result). */
  ticks: boolean;
}

/** Longest text a card carries per field: enough for real names, short enough for a QR code. */
export const LIMIT = { model: 64, quant: 24, engine: 40, suite: 48, machine: 48, cpu: 48, os: 24, owner: 32, label: 40, detail: 48 } as const;

function text(v: string | null | undefined, max: number): string | null {
  // Control and direction-override characters could rearrange or hide what a card says.
  const s = (v ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();
  return s ? [...s].slice(0, max).join("").trim() : null;
}

function number(v: string | null, max: number): number | null {
  if (v == null || !/^\d+(\.\d+)?$/.test(v)) return null;
  const n = Number(v);
  return n > 0 && n <= max ? n : null;
}

const short = (n: number) => String(Number(n.toPrecision(4)));

/** Old readers ignore new keys and additional columns at the end of a row. */
function details(d: RunDetails): string {
  const p = d.power;
  if (!d.slots && !p) return "";
  return [d.slots || "", ...(p ? [short(p.meanW), short(p.seconds), p.partial ? "1" : "0"] : [])].join(",");
}

function readDetails(value?: string | null): RunDetails {
  const [count, watts, seconds, partial] = (value ?? "").split(",");
  const slots = number(count, 65536);
  const w = watts === "0" ? 0 : number(watts, 100_000);
  const s = number(seconds, 31_536_000);
  return {
    ...(slots && Number.isInteger(slots) ? { slots } : {}),
    ...(w != null && s && (partial === "1" || partial === "0") ? { power: { meanW: w, seconds: s, partial: partial === "1" } } : {}),
  };
}

export const slotText = (n?: number) => n ? String(n) + (n === 1 ? " slot" : " slots") : "Slots unknown";

export function wattsText(n: number): string {
  return (n > 0 && n < 0.1 ? "<0.1" : String(Number(n.toFixed(n < 10 ? 1 : 0)))) + " W";
}

export function energyText(wh: number): string {
  return (wh > 0 && wh < 0.001 ? "<0.001" : String(Number(wh.toFixed(wh < 1 ? 3 : 2)))) + " Wh";
}

export function powerText(p: CardPower): string {
  return wattsText(p.meanW) + " GPU average, estimated " + energyText(p.meanW * p.seconds / 3600) +
    " over " + secondsText(p.seconds) + " sampled" + (p.partial ? " (gaps excluded)" : "");
}

/** The part of the link after "#", readable on purpose: people can see what they are sharing. */
export function encodeCard(c: Card): string {
  const p = new URLSearchParams();
  const put = (k: string, v: string | null) => { if (v) p.set(k, v); };
  put("m", text(c.model, LIMIT.model));
  put("q", text(c.quant, LIMIT.quant));
  put("t", short(c.tps));
  put("f", c.ttft ? short(c.ttft) : null);
  put("p", c.prefill ? short(c.prefill) : null);
  put("c", c.context ? String(Math.round(c.context)) : null);
  put("e", text(c.engine, LIMIT.engine));
  put("s", text(c.suite, LIMIT.suite));
  put("th", c.thinking);
  put("x", c.noisy ? "1" : null);
  put("d", c.day);
  put("d0", c.since);
  put("g", text(c.machine, LIMIT.machine));
  put("v", c.vramGb ? short(c.vramGb) : null);
  put("r", c.ramGb ? short(c.ramGb) : null);
  put("u", c.unified ? "1" : null);
  put("cpu", text(c.cpu, LIMIT.cpu));
  put("o", text(c.os, LIMIT.os));
  put("n", text(c.owner, LIMIT.owner));
  put("k", c.look === "graphite" ? null : c.look);
  put("nt", c.ticks ? null : "1");
  if (c.rows.length) put("y", c.layout);
  else put("run", details(c));
  // Append metrics to their own row, so sorting cannot detach watts from the run.
  for (const r of c.rows) {
    const cols = [short(r.tps), r.noisy ? "1" : "", text(r.label, LIMIT.label)?.replace(/\|/g, "/"), text(r.detail, LIMIT.detail)?.replace(/\|/g, "/")];
    if (details(r)) cols.push(details(r));
    p.append("i", cols.join("|"));
  }
  return p.toString();
}

/** The card as a link. With `short`, the page passes on that short link instead of the long one. */
export function cardUrl(c: Card, to: { short?: string; page?: string } = {}): string {
  return `${to.page ?? CARD_PAGE}#${encodeCard(c)}${to.short ? `&at=${encodeURIComponent(to.short)}` : ""}`;
}

/** The short link a card link carries. Only the community server's own form counts, so a made-up
 *  link cannot have the page hand out an address somewhere else. */
export function shortLinkIn(hash: string): string | null {
  const at = new URLSearchParams(hash.replace(/^#/, "")).get("at") ?? "";
  return /^https:\/\/[a-z0-9-]+\.convex\.site\/c\/[A-Za-z0-9]{10}$/.test(at) ? at : null;
}

/** What to paste to show a card elsewhere: a frame that flips, and a picture for Markdown. */
export function embedCode(short: string, title: string): string {
  const name = title.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return `<iframe src="${short}/embed" title="${name}" width="540" height="405" style="border:0;max-width:100%;height:auto;aspect-ratio:4/3" loading="lazy"></iframe>`;
}

export function markdownCode(short: string, title: string): string {
  return `[![${title.replace(/[[\]\\]/g, "\\$&")}](${short}.png)](${short})`;
}

function validDay(v: string | null): string | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : null;
}

function readRow(v: string): CardRow | null {
  const [tps, noisy, label, detail, run] = v.split("|");
  const n = number(tps, 100_000);
  const name = text(label, LIMIT.label);
  return n && name ? { tps: n, noisy: noisy === "1", label: name, detail: text(detail, LIMIT.detail), ...readDetails(run) } : null;
}

/** The card a link describes, or null when a required part is missing or makes no sense. */
export function decodeCard(hash: string): Card | null {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const model = text(p.get("m"), LIMIT.model);
  const engine = text(p.get("e"), LIMIT.engine);
  const machine = text(p.get("g"), LIMIT.machine);
  const tps = number(p.get("t"), 100_000);
  const ramGb = number(p.get("r"), 100_000);
  const day = validDay(p.get("d"));
  if (!model || !engine || !machine || !tps || !day) return null;
  const items = p.getAll("i");
  const rows = items.map(readRow).filter((r): r is CardRow => !!r).sort((a, b) => b.tps - a.tps);
  // A line that cannot be read means a damaged link, not a shorter card.
  if (rows.length !== items.length || rows.length === 1 || rows.length > MAX_ROWS) return null;
  const thinking = p.get("th") ?? "";
  return {
    model, engine, machine, tps: rows[0]?.tps ?? tps, ramGb, day,
    ...(!rows.length && readDetails(p.get("run"))),
    quant: text(p.get("q"), LIMIT.quant),
    ttft: number(p.get("f"), 100_000),
    prefill: number(p.get("p"), 10_000_000),
    context: number(p.get("c"), 100_000_000),
    suite: text(p.get("s"), LIMIT.suite) ?? "quick",
    thinking: ["off", "on", "mixed"].includes(thinking) ? thinking : "default",
    noisy: p.get("x") === "1",
    vramGb: number(p.get("v"), 100_000),
    unified: p.get("u") === "1",
    cpu: text(p.get("cpu"), LIMIT.cpu),
    os: text(p.get("o"), LIMIT.os) ?? "",
    owner: text(p.get("n"), LIMIT.owner),
    since: validDay(p.get("d0")),
    rows,
    layout: LAYOUTS.find((x) => x === p.get("y")) ?? "bars",
    look: LOOKS.find((x) => x === p.get("k")) ?? "graphite",
    ticks: p.get("nt") !== "1",
  };
}

/** A speed as the card prints it: whole numbers from 20 up, one decimal below. */
export function figure(n: number): string {
  return n >= 20 ? Math.round(n).toLocaleString("en-US") : n.toFixed(1).replace(/\.0$/, "");
}

export function secondsText(s: number): string {
  return s < 0.995 ? `${Math.max(1, Math.round(s * 1000))} ms` : `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
}

/** 32768 is "32K", 1048576 is "1M". */
export function contextText(n: number): string {
  if (n >= 1024 * 1024) return `${Number((n / 1024 / 1024).toFixed(1))}M`;
  return n >= 1024 ? `${Math.round(n / 1024)}K` : String(Math.round(n));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-28" is "28 Nov 2026" in every browser. */
export function dayText(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** The day of the run, or the days of several: "28 Nov to 22 Dec 2026". */
export function daysText(c: Card): string {
  if (!c.since || c.since === c.day) return dayText(c.day);
  const from = dayText(c.since);
  return `${c.since.slice(0, 4) === c.day.slice(0, 4) ? from.slice(0, -5) : from} to ${dayText(c.day)}`;
}

/** Null when the card does not say (its owner left it off). */
export function memoryText(c: Card): string | null {
  if (c.unified) return c.ramGb ? `${figureGb(c.ramGb)} unified memory` : null;
  return c.vramGb ? `${figureGb(c.vramGb)} VRAM` : "No graphics card used";
}

export const figureGb = (n: number) => `${n >= 10 ? Math.round(n) : Number(n.toFixed(1))} GiB`;

/** How the number was measured, in one line. */
export function conditions(c: Card): string {
  const thinking = c.thinking === "default" ? "thinking not set" : `thinking ${c.thinking}`;
  return `${c.suite[0].toUpperCase()}${c.suite.slice(1)} suite, one request at a time, ${thinking}`;
}

/** The line under a card of several results. */
export function sharedConditions(c: Card): string {
  return `Tokens per second, one request at a time, ${c.thinking === "default" ? "thinking not set" : `thinking ${c.thinking}`}`;
}

/** The small print on the back. */
export function backNote(c: Card): string {
  if (!c.rows.length) return `${conditions(c)}, ${daysText(c)}`;
  return `${c.suite[0].toUpperCase()}${c.suite.slice(1)}, ${daysText(c)}`;
}

/** Each face in words, for screen readers: the faces themselves are drawn. */
export function spokenFront(c: Card): string {
  if (c.rows.length) {
    return `${c.model} on ${c.machine}: ${c.rows.map((r) => `${r.label}${r.detail ? ` (${r.detail})` : ""} ${figure(r.tps)}${r.noisy ? ", noisy run" : ""}`).join("; ")}. ${sharedConditions(c)}`;
  }
  return [
    `${c.model}${c.quant ? ` ${c.quant}` : ""} on ${c.engine}: ${figure(c.tps)} tokens per second`,
    c.ttft ? `first token in ${secondsText(c.ttft)}` : "",
    c.prefill ? `reads ${figure(c.prefill)} tokens per second` : "",
    c.context ? `${contextText(c.context)} context` : "",
    c.machine,
    c.power ? wattsText(c.power.meanW) + " GPU average" : (c.vramGb || c.unified ? memoryText(c) : ""),
    c.slots ? slotText(c.slots) : "",
    c.thinking === "default" ? "thinking not set" : "thinking " + c.thinking,
    c.noisy ? "noisy run" : "",
  ].filter(Boolean).join(", ");
}

export function spokenBack(c: Card): string {
  return [
    `${c.owner ? `${c.owner}'s setup` : "The setup"}: ${[c.machine, memoryText(c)].filter(Boolean).join(", ")}`,
    c.cpu ?? "",
    c.unified || !c.ramGb ? "" : `${figureGb(c.ramGb)} RAM`,
    c.os,
    ...(c.rows.length ? c.rows : [c]).map((r) =>
      ["label" in r ? r.label : "", slotText(r.slots), r.power ? powerText(r.power) : ""].filter(Boolean).join(", ")
    ),
    backNote(c),
  ].filter(Boolean).join(", ");
}
