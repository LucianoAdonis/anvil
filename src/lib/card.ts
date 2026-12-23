// The flip card: one benchmark result on the front, the machine it ran on behind it.
//
// A card travels as a link, https://anvil.neorgon.com/card/#m=...&t=..., and everything on it is
// in the part after the "#". Browsers never send that part to a server, so a card needs no upload
// and nobody but the people holding the link can read it. The app and the web page share this
// file (vite.card.config.ts), so both draw the same card from the same link.
//
// The web page reads links anyone can write: decodeCard accepts only known fields, bounded text
// and sane numbers.

export const CARD_PAGE = "https://anvil.neorgon.com/card/";

export interface Card {
  model: string;
  quant: string | null;
  /** Decode speed of one request, tokens per second. */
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
  /** The calendar day of the run, YYYY-MM-DD. */
  day: string;
  /** "RTX 5090", "2x RTX 3090", "Apple M4 Max", or the CPU's name without a GPU. */
  machine: string;
  vramGb: number | null;
  ramGb: number;
  unified: boolean;
  /** Null when the machine line already names the chip. */
  cpu: string | null;
  os: string;
  /** Whose machine it is, only if they typed a name. */
  owner: string | null;
}

/** Longest text a card carries per field: enough for real names, short enough for a QR code. */
export const LIMIT = { model: 64, quant: 24, engine: 40, suite: 24, machine: 48, cpu: 48, os: 24, owner: 32 } as const;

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
  put("g", text(c.machine, LIMIT.machine));
  put("v", c.vramGb ? short(c.vramGb) : null);
  put("r", short(c.ramGb));
  put("u", c.unified ? "1" : null);
  put("cpu", text(c.cpu, LIMIT.cpu));
  put("o", text(c.os, LIMIT.os));
  put("n", text(c.owner, LIMIT.owner));
  return p.toString();
}

export function cardUrl(c: Card): string {
  return `${CARD_PAGE}#${encodeCard(c)}`;
}

function validDay(v: string | null): string | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : null;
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
  if (!model || !engine || !machine || !tps || !ramGb || !day) return null;
  const thinking = p.get("th") ?? "";
  return {
    model, engine, machine, tps, ramGb, day,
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

export function memoryText(c: Card): string {
  if (c.unified) return `${figureGb(c.ramGb)} unified memory`;
  return c.vramGb ? `${figureGb(c.vramGb)} VRAM` : "No graphics card used";
}

export const figureGb = (n: number) => `${n >= 10 ? Math.round(n) : Number(n.toFixed(1))} GB`;

/** How the number was measured, in one line. */
export function conditions(c: Card): string {
  const thinking = c.thinking === "default" ? "thinking not set" : `thinking ${c.thinking}`;
  return `${c.suite[0].toUpperCase()}${c.suite.slice(1)} suite, one request at a time, ${thinking}`;
}

/** Each face in words, for screen readers: the faces themselves are drawn. */
export function spokenFront(c: Card): string {
  return [
    `${c.model}${c.quant ? ` ${c.quant}` : ""} on ${c.engine}: ${figure(c.tps)} tokens per second`,
    c.ttft ? `first token in ${secondsText(c.ttft)}` : "",
    c.prefill ? `reads ${figure(c.prefill)} tokens per second` : "",
    c.context ? `${contextText(c.context)} context` : "",
    c.noisy ? "noisy run" : "",
  ].filter(Boolean).join(", ");
}

export function spokenBack(c: Card): string {
  return [
    `${c.owner ? `${c.owner}'s setup` : "The setup"}: ${c.machine}, ${memoryText(c)}`,
    c.cpu ?? "",
    c.unified ? "" : `${figureGb(c.ramGb)} RAM`,
    c.os,
    `${conditions(c)}, ${dayText(c.day)}`,
  ].filter(Boolean).join(", ");
}
