// Draws the two faces of a flip card (card.ts) on a canvas, and both together as one picture to
// save. One drawing for the app, the web page and the PNG, so they can never disagree.
//
// Front: the result, or several as bars or a list. The rows of ticks on a single result are the
// speed itself, one tick per token written in one second. Back: the other ground, the machine, with a QR code that opens the card for flipping.
// No timing colours: those are for like-for-like races (DESIGN.md), and a card stands alone.
import qrcode from "qrcode-generator";
import { backNote, contextText, figure, figureGb, memoryText, secondsText, sharedConditions, type Card, type Look } from "./card";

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

/** The anvil and its spark, from assets/anvil-mark.svg, on a 32 grid. */
const MARK = "M4 10H28V14H24C22 14 20 15 20 17V20H24V24H8V20H12V17.5C12 15.5 10.5 14.4 8.5 13.8C6.4 13.2 4.8 12 4 10ZM25 1.5L26.1 3.9L28.5 5L26.1 6.1L25 8.5L23.9 6.1L21.5 5L23.9 3.9Z";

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

function brand(ctx: Ctx, right: number, y: number, color: string): void {
  const width = put(ctx, "Anvil", right, y, 38, color, FACE, "right");
  ctx.save();
  ctx.translate(right - width - 48, y - 33);
  ctx.scale(1.25, 1.25);
  ctx.fill(new Path2D(MARK));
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

  fitLine(ctx, c.model, PAD, 112, RIGHT - PAD, 68, 42, paint.ink);
  if (c.rows.length) {
    drawRows(ctx, c, paint);
    rule(ctx, PAD, 556, RIGHT - PAD, paint.rule);
    fitLine(ctx, sharedConditions(c), PAD, 620, RIGHT - PAD - 190, 34, 26, paint.second, LABEL);
    brand(ctx, RIGHT, 622, paint.ink);
    return;
  }
  fitLine(ctx, [c.quant, c.engine].filter(Boolean).join("  ·  "), PAD, 164, RIGHT - PAD, 38, 30, paint.second);

  // No thousands comma at this size: its tail would hang into the ticks.
  const n = figure(c.tps).replace(",", "");
  // Without the ticks the figure takes their room.
  const [px, y] = c.ticks ? [230, 378] : [330, 486];
  const width = put(ctx, n, PAD - 8, y, px, paint.ink);
  put(ctx, "tokens", PAD + width + 14, y - 46, 46, paint.ink);
  put(ctx, "per second", PAD + width + 14, y, 46, paint.ink);
  if (c.noisy) put(ctx, "Noisy run", RIGHT, y, 36, paint.second, LABEL, "right");

  if (c.ticks) {
    drawTicks(ctx, c.tps, 416, 64, paint.ink);
    put(ctx, c.tps > 640 ? "More than 640 tokens in one second" : "One second of writing, one line per token", PAD, 524, 34, paint.second, LABEL);
  }

  rule(ctx, PAD, 556, RIGHT - PAD, paint.rule);
  const stats: [string, string][] = [];
  if (c.ttft) stats.push([secondsText(c.ttft), "to first token"]);
  if (c.prefill) stats.push([figure(c.prefill), "tok/s reading"]);
  if (c.context) stats.push([contextText(c.context), "context"]);
  let x = PAD;
  for (const [value, label] of stats) {
    const v = put(ctx, value, x, 622, 40, paint.ink);
    x += v + 10;
    x += put(ctx, label, x, 622, 34, paint.second, LABEL) + 34;
  }
  brand(ctx, RIGHT, 622, paint.ink);
}

function drawQr(ctx: Ctx, url: string, x: number, y: number, size: number): void {
  const qr = qrcode(0, "L");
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

  const qr = 380;
  const qrX = RIGHT - qr;
  const width = qrX - PAD - 44;
  fitLine(ctx, c.owner ? `${c.owner}'s setup` : "The setup", PAD, 100, width, 40, 30, paint.second);
  fitLine(ctx, c.machine, PAD, 184, width, 84, 44, paint.ink);
  const memory = memoryText(c);
  if (memory) fitLine(ctx, memory, PAD, 240, width, 44, 32, paint.ink);

  const rows = [c.cpu, c.unified || !c.ramGb ? null : `${figureGb(c.ramGb)} RAM`, c.os || null].filter((s): s is string => !!s);
  let y = 276;
  for (const row of rows) {
    rule(ctx, PAD, y, width, paint.rule);
    fitLine(ctx, row, PAD, y + 48, width, 38, 28, paint.ink);
    y += 68;
  }
  if (rows.length) rule(ctx, PAD, y, width, paint.rule);

  drawQr(ctx, url, qrX, PAD, qr);
  put(ctx, "Scan to flip this card", qrX + qr / 2, PAD + qr + 46, 36, paint.ink, LABEL, "center");

  rule(ctx, PAD, 556, RIGHT - PAD, paint.rule);
  fitLine(ctx, backNote(c), PAD, 620, RIGHT - PAD - 190, 34, 26, paint.second, LABEL);
  brand(ctx, RIGHT, 622, paint.ink);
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
