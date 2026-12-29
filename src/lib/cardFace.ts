// Draws the two faces of a flip card (card.ts) on a canvas, and both together as one picture to
// save. One drawing for the app, the web page and the PNG, so they can never disagree.
//
// Front: the result, or several as bars or a list. The rows of ticks on a single result are the
// speed itself, one tick per token written in one second. Back: the other ground, the machine, with a QR code that opens the card for flipping.
// No timing colours: those are for like-for-like races (DESIGN.md), and a card stands alone.
import qrcode from "qrcode-generator";
import { energyText, wattsText, slotText, backNote, contextText, figure, figureGb, memoryText, secondsText, sharedConditions, type Card, type Look } from "./card";

export const CARD_W = 1080;
export const CARD_H = 680;
const PAD = 60;
const RIGHT = CARD_W - PAD;

interface Paint { ground: string; ink: string; second: string; rule: string }

const GRAPHITE: Paint = { ground: "#121316", ink: "#f7f5f1", second: "#a9a59e", rule: "#45464d" };
const PAPER: Paint = { ground: "#f8f8f6", ink: "#141518", second: "#5a5853", rule: "#c9c8c2" };

/** Each look: the front's paint, then the back's. Every text pair clears 4.5:1 (card.test.ts). */
export const PAINT: Record<Look, [Paint, Paint]> = {
  graphite: [GRAPHITE, PAPER],
  paper: [PAPER, GRAPHITE],
  steel: [{ ground: "#17344d", ink: "#f4f7fa", second: "#a9c0d4", rule: "#3f5f7b" }, PAPER],
  copper: [{ ground: "#5a2d14", ink: "#fbf4ee", second: "#e0b99c", rule: "#855438" }, PAPER],
};

const FACE = '"D-DIN", "DIN Alternate", "Bahnschrift", system-ui, sans-serif';
const LABEL = '"D-DIN Condensed", "DIN Condensed", "Bahnschrift SemiCondensed", "D-DIN", system-ui, sans-serif';
const font = (px: number, family = FACE) => `700 ${px}px ${family}`;

/** Canvas text does not wait for web fonts: load them before the first drawing. */
export async function loadCardFonts(): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) return;
  await Promise.all([document.fonts.load('700 40px "D-DIN"'), document.fonts.load('700 40px "D-DIN Condensed"')]).catch(() => undefined);
}

type Ctx = CanvasRenderingContext2D;

function put(ctx: Ctx, s: string, x: number, y: number, px: number, color: string, family = FACE, align: CanvasTextAlign = "left"): number {
  ctx.font = font(px, family);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(s, x, y);
  return ctx.measureText(s).width;
}

/** Cut with an ellipsis so the text fits. */
function clip(ctx: Ctx, s: string, width: number): string {
  if (ctx.measureText(s).width <= width) return s;
  let cut = [...s];
  while (cut.length > 1 && ctx.measureText(`${cut.join("")}…`).width > width) cut = cut.slice(0, -1);
  return `${cut.join("").trimEnd()}…`;
}

/** One line, as large as fits between `max` and `min` px; then condensed, and cut only after that.
 *  Returns the width drawn. */
function fitLine(ctx: Ctx, s: string, x: number, y: number, width: number, max: number, min: number, color: string, family = FACE): number {
  let px = max;
  ctx.font = font(px, family);
  while (px > min && ctx.measureText(s).width > width) ctx.font = font(--px, family);
  if (family === FACE && ctx.measureText(s).width > width) {
    return fitLine(ctx, s, x, y, width, max, min, color, LABEL);
  }
  return put(ctx, clip(ctx, s, width), x, y, px, color, family);
}

function rule(ctx: Ctx, x: number, y: number, width: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, width, 2);
}

/** Neorgon family gauge and anvil, in the same colours as the web and desktop tile. */
function brand(ctx: Ctx, right: number, y: number, color: string): void {
  const width = put(ctx, "Anvil", right, y, 44, color, FACE, "right");
  ctx.save();
  ctx.translate(right - width - 72, y - 47);
  ctx.strokeStyle = ctx.fillStyle = "#0b121b";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.lineWidth = 6;
  ctx.fill(new Path2D("M27.50 5.10A9 9 0 0 1 36.50 5.10L53.05 14.65A9 9 0 0 1 57.55 22.45L57.55 41.55A9 9 0 0 1 53.05 49.35L36.50 58.90A9 9 0 0 1 27.50 58.90L10.95 49.35A9 9 0 0 1 6.45 41.55L6.45 22.45A9 9 0 0 1 10.95 14.65Z"));
  ctx.translate(32, 32);
  ctx.scale(1.22, 1.22);
  ctx.translate(-32, -32);
  ctx.strokeStyle = ctx.fillStyle = "#8cc0ee";
  ctx.lineWidth = 3.2;
  ctx.stroke(new Path2D("M17 33a15 15 0 0 1 30 0"));
  ctx.fill(new Path2D("M19.5 39h25l-3.5 3.6h-4.5v2.6h3.5v3.3h-15v-3.3h3.5v-2.6h-5.5c-1.8 0-3.2-1.6-3.5-3.6Z"));
  ctx.strokeStyle = ctx.fillStyle = "#f3f0fa";
  ctx.stroke(new Path2D("M32 33l7.5-9.5"));
  ctx.beginPath();
  ctx.arc(32, 33, 2.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export interface Ticks { rows: number; perRow: number; total: number }

/** How to lay out one tick per token of one second: a row stays readable up to 160 ticks, and
 *  past 640 tokens the four rows are simply full. */
export function tickLayout(tps: number): Ticks {
  const total = Math.max(1, Math.min(640, Math.round(tps)));
  const rows = Math.ceil(total / 160);
  return { rows, perRow: Math.ceil(total / rows), total };
}

function drawTicks(ctx: Ctx, tps: number, y: number, height: number, color: string): void {
  const { rows, perRow, total } = tickLayout(tps);
  const gap = 8;
  const h = (height - gap * (rows - 1)) / rows;
  const step = (RIGHT - PAD) / perRow;
  const w = Math.min(6, Math.max(2, step * 0.42));
  ctx.fillStyle = color;
  for (let i = 0; i < total; i++) ctx.fillRect(PAD + (i % perRow) * step, y + Math.floor(i / perRow) * (h + gap), w, h);
}

/** A line's name with its detail beside it, sharing `room`. */
function nameAndDetail(ctx: Ctx, label: string, detail: string, x: number, y: number, room: number, px: number, paint: Paint): void {
  const used = fitLine(ctx, label, x, y, detail ? room * 0.62 : room, px, 26, paint.ink);
  if (detail) fitLine(ctx, detail, x + used + 18, y, room - used - 18, 34, 26, paint.second, LABEL);
}

/** Several results: each line's name, what ran it and its speed, as bars to scale or large figures. */
function drawRows(ctx: Ctx, c: Card, paint: Paint): void {
  const top = 156;
  const pitch = Math.min(118, (540 - top) / c.rows.length);
  const most = Math.max(...c.rows.map((r) => r.tps));
  const bars = c.layout === "bars";
  // Fewer lines get larger type, and the group keeps to the middle of its space.
  const name = pitch > 90 ? 42 : 36;
  const px = bars ? (pitch > 90 ? 58 : 46) : Math.min(96, pitch * 0.82);
  const start = top + Math.max(0, (540 - top - pitch * c.rows.length) / 2);
  ctx.font = font(px);
  const figures = Math.max(...c.rows.map((r) => ctx.measureText(figure(r.tps)).width));

  c.rows.forEach((r, i) => {
    const y = start + i * pitch;
    const detail = [r.detail, r.noisy ? "noisy run" : null].filter(Boolean).join(", ");
    if (bars) {
      const base = y + pitch - 30;
      put(ctx, figure(r.tps), RIGHT, base, px, paint.ink, FACE, "right");
      nameAndDetail(ctx, r.label, detail, PAD, base, RIGHT - PAD - figures - 40, name, paint);
      ctx.fillStyle = paint.rule;
      ctx.fillRect(PAD, base + 14, RIGHT - PAD, 10);
      ctx.fillStyle = paint.ink;
      ctx.fillRect(PAD, base + 14, Math.max(4, ((RIGHT - PAD) * r.tps) / most), 10);
    } else {
      if (i > 0) rule(ctx, PAD, y, RIGHT - PAD, paint.rule);
      const base = y + pitch / 2 + px * 0.35;
      put(ctx, figure(r.tps), PAD + figures, base, px, paint.ink, FACE, "right");
      const x = PAD + figures + 36;
      if (detail && pitch > 90) {
        fitLine(ctx, r.label, x, y + pitch / 2 - 4, RIGHT - x, name, 28, paint.ink);
        fitLine(ctx, detail, x, y + pitch / 2 + 36, RIGHT - x, 34, 26, paint.second, LABEL);
      } else {
        nameAndDetail(ctx, r.label, detail, x, base, RIGHT - x, name, paint);
      }
    }
  });
}

export function drawFront(ctx: Ctx, c: Card): void {
  const [paint] = PAINT[c.look];
  ctx.fillStyle = paint.ground;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.textBaseline = "alphabetic";

  const accent = c.look === "paper" ? "#215780" : c.look === "copper" ? "#ffd194" : "#9ed0ff";
  fitLine(ctx, c.machine, PAD, 78, RIGHT - PAD - 200, 42, 30, accent);
  brand(ctx, RIGHT, 78, paint.ink);
  fitLine(ctx, c.model, PAD, 151, RIGHT - PAD, 62, 38, paint.ink);
  if (c.rows.length) {
    drawRows(ctx, c, paint);
    rule(ctx, PAD, 556, RIGHT - PAD, paint.rule);
    fitLine(ctx, sharedConditions(c), PAD, 620, RIGHT - PAD, 36, 26, paint.second, LABEL);
    return;
  }
  fitLine(ctx, [c.quant, c.engine, c.noisy ? "Noisy run" : null].filter(Boolean).join("  ·  "), PAD, 205, RIGHT - PAD, 38, 28, paint.second);

  // The large number is the single-request speed. GPU readings cover the whole sampled window.
  const n = figure(c.tps);
  const y = c.ticks ? 398 : 453;
  const memory = c.unified ? c.ramGb : c.vramGb;
  const width = fitLine(ctx, n, PAD - 6, y, c.power || memory ? 430 : 690, c.ticks ? 211 : 245, 82, paint.ink);
  put(ctx, "tokens", PAD + width + 18, y - 48, 46, paint.ink);
  put(ctx, "per second", PAD + width + 18, y, 46, paint.ink);
  if (c.power) {
    put(ctx, wattsText(c.power.meanW), RIGHT, y - 48, 60, accent, FACE, "right");
    put(ctx, "GPU average", RIGHT, y, 36, paint.second, LABEL, "right");
  } else if (memory) {
    put(ctx, figureGb(memory), RIGHT, y - 48, 60, accent, FACE, "right");
    put(ctx, c.unified ? "Unified memory" : "VRAM", RIGHT, y, 36, paint.second, LABEL, "right");
  }
  if (c.ticks) {
    drawTicks(ctx, c.tps, 436, 43, accent);
    put(ctx, c.tps > 640 ? "Over 640 tokens per second" : "One second of writing, one line per token", PAD, 521, 31, paint.second, LABEL);
  }

  rule(ctx, PAD, 550, RIGHT - PAD, paint.rule);
  const stats: [string, string][] = [];
  if (c.ttft) stats.push([secondsText(c.ttft), "First token"]);
  if (c.prefill) stats.push([figure(c.prefill) + " tok/s", "Prompt reading"]);
  if (c.context) stats.push([contextText(c.context), "Context"]);
  if (stats.length === 0) stats.push(["1 at a time", "Requests"]);
  if (stats.length < 3 && c.slots) stats.push([String(c.slots), "Parallel slots"]);
  if (stats.length < 2) stats.push([c.suite, "Suite"]);
  stats.push([c.thinking === "default" ? "Default" : c.thinking, "Thinking"]);
  const column = (RIGHT - PAD) / stats.length;
  stats.forEach(([value, label], i) => {
    const x = PAD + i * column;
    put(ctx, label, x, 591, 31, paint.second, LABEL);
    fitLine(ctx, value, x, 641, column - 12, 43, 26, paint.ink);
  });
}

function drawQr(ctx: Ctx, url: string, x: number, y: number, size: number): void {
  // QR version 40-L holds at most 2,953 ASCII bytes. A long international title
  // may exceed that limit. Keep the image usable and never encode a truncated link.
  if (url.length > 2953) return;
  const qr = qrcode(0, "L"); // Auto size, level L.
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount();
  // Whole pixels per module, on white with the four-module margin scanners need.
  const cell = Math.floor(size / (n + 8));
  const offset = Math.floor((size - cell * n) / 2);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x, y, size, size);
  ctx.fillStyle = "#000000";
  for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) if (qr.isDark(r, col)) ctx.fillRect(x + offset + col * cell, y + offset + r * cell, cell, cell);
}

export function drawBack(ctx: Ctx, c: Card, url: string): void {
  const paint = PAINT[c.look][1];
  ctx.fillStyle = paint.ground;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.textBaseline = "alphabetic";

  const runs = c.rows.length ? c.rows : [c];
  const hasPower = runs.some((r) => r.power);
  const qr = 356;
  const qrX = RIGHT - qr;
  const width = qrX - PAD - 42;
  fitLine(ctx, c.owner ? `${c.owner}'s setup` : "The setup", PAD, 82, width, 41, 28, paint.second);
  fitLine(ctx, c.machine, PAD, 163, width, 77, 39, paint.ink);
  const memory = [memoryText(c), !c.unified && c.ramGb ? `${figureGb(c.ramGb)} RAM` : null].filter(Boolean);
  fitLine(ctx, memory.join("  ·  "), PAD, 215, width, 40, 28, paint.ink);
  fitLine(ctx, [c.cpu, c.os].filter(Boolean).join("  ·  "), PAD, 264, width, 36, 26, paint.second);

  if (url.length <= 2953) {
    drawQr(ctx, url, qrX, 42, qr);
    put(ctx, "Scan to open", qrX + qr / 2, 440, 33, paint.ink, LABEL, "center");
  } else {
    put(ctx, "Use the shared link", qrX, 144, 38, paint.ink, LABEL);
  }
  rule(ctx, PAD, 294, width, paint.rule);
  if (c.rows.length) {
    // Same ordering as the front. Keep average draw tied to the right result.
    const pitch = Math.min(56, 225 / c.rows.length);
    c.rows.forEach((r, i) => {
      const y = 294 + (i + 1) * pitch;
      fitLine(ctx, r.label, PAD, y, hasPower ? 248 : 360, 34, 25, paint.ink);
      put(ctx, slotText(r.slots), hasPower ? 323 : 440, y, 28, paint.second, LABEL);
      if (hasPower) put(ctx, r.power ? wattsText(r.power.meanW) : "n/a", PAD + width, y, 34, paint.ink, FACE, "right");
    });
    if (hasPower) put(ctx, "Average GPU draw across sampled intervals", PAD, 559, 29, paint.second, LABEL);
  } else {
    fitLine(ctx, slotText(c.slots), PAD, 349, width, 37, 28, paint.ink);
    if (c.power) {
      const p = c.power;
      const wh = energyText(p.meanW * p.seconds / 3600);
      fitLine(ctx, wh + " estimated GPU energy", PAD, 425, width, 44, 30, paint.ink);
      fitLine(ctx, wattsText(p.meanW) + " average over " + secondsText(p.seconds) + " sampled", PAD, 478, width, 36, 28, paint.second);
      put(ctx, "One GPU, all workloads" + (p.partial ? " · gaps excluded" : ""), PAD, 537, 32, paint.second, LABEL);
    } else {
      fitLine(ctx, c.model, PAD, 427, width, 47, 31, paint.ink);
      fitLine(ctx, [c.engine, c.quant].filter(Boolean).join("  ·  "), PAD, 478, width, 36, 26, paint.second);
      fitLine(ctx, figure(c.tps) + " tokens per second", PAD, 536, width, 36, 26, paint.ink);
    }
  }
  rule(ctx, PAD, 579, RIGHT - PAD, paint.rule);
  fitLine(ctx, backNote(c), PAD, 636, RIGHT - PAD - 198, 33, 25, paint.second, LABEL);
  brand(ctx, RIGHT, 636, paint.ink);
}

/** Size a canvas for the pixels it is shown at and draw one face on it. */
export function paintFace(canvas: HTMLCanvasElement, face: "front" | "back", c: Card, url: string, scale: number): void {
  canvas.width = Math.round(CARD_W * scale);
  canvas.height = Math.round(CARD_H * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(canvas.width / CARD_W, 0, 0, canvas.height / CARD_H, 0, 0);
  if (face === "front") drawFront(ctx, c);
  else drawBack(ctx, c, url);
}

const MARGIN = 60;
const SHEET_SCALE = 1.5;

/** Both faces, one above the other, as a PNG for chats that do not open links. */
export async function cardPng(c: Card, url: string): Promise<Blob> {
  await loadCardFonts();
  const sheet = document.createElement("canvas");
  sheet.width = (CARD_W + MARGIN * 2) * SHEET_SCALE;
  sheet.height = (CARD_H * 2 + MARGIN * 3) * SHEET_SCALE;
  const ctx = sheet.getContext("2d");
  if (!ctx) throw new Error("This window cannot draw pictures.");
  ctx.fillStyle = "#dcdbd6";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  (["front", "back"] as const).forEach((face, i) => {
    const one = document.createElement("canvas");
    paintFace(one, face, c, url, SHEET_SCALE);
    ctx.save();
    ctx.beginPath();
    const x = MARGIN * SHEET_SCALE;
    const y = (MARGIN + i * (CARD_H + MARGIN)) * SHEET_SCALE;
    ctx.roundRect(x, y, one.width, one.height, 14 * SHEET_SCALE);
    ctx.clip();
    ctx.drawImage(one, x, y);
    ctx.restore();
  });
  return new Promise((resolve, reject) => sheet.toBlob((b) => (b ? resolve(b) : reject(new Error("The picture could not be made."))), "image/png"));
}

/** A file name from the card: "anvil-card-qwen3.6-35b-a3b-rtx-5090.png". */
export function cardFileName(c: Card): string {
  const slug = `${c.model}-${c.machine}`.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 80);
  return `anvil-card${slug ? `-${slug}` : ""}.png`;
}
