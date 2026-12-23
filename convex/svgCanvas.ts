// The few canvas calls that src/lib/cardFace.ts uses, written out as SVG: the server draws a card
// with the app's own drawing code and no browser. Text becomes outlines (cardGlyphs.ts), so the
// picture needs no fonts either.
import { GLYPHS } from "./cardGlyphs";

/** Stands in for the browser's Path2D: cardFace.ts only makes one from SVG path data. */
class PathData {
  constructor(readonly d: string) {}
}

/** Thrown for a character the outlines do not have (Japanese, emoji). */
export class NoGlyph extends Error {}

const num = (n: number) => String(Number(n.toFixed(2)));

export class SvgCanvas {
  font = '700 10px "D-DIN"';
  fillStyle = "#000000";
  textAlign = "left";
  textBaseline = "alphabetic";
  private at = "";
  private readonly saved: string[] = [];
  private readonly parts: string[] = [];

  private glyphs(text: string): { px: number; glyphs: [number, string][] } {
    const m = /^700 ([\d.]+)px "([^"]+)"/.exec(this.font);
    const face = m && GLYPHS[m[2]];
    if (!m || !face) throw new Error(`no outlines for ${this.font}`);
    const glyphs = [...text].map((c) => {
      const g = Object.hasOwn(face, c) ? face[c] : undefined;
      if (!g) throw new NoGlyph(c);
      return g;
    });
    return { px: Number(m[1]), glyphs };
  }

  measureText(text: string): { width: number } {
    const { px, glyphs } = this.glyphs(text);
    return { width: (glyphs.reduce((sum, [w]) => sum + w, 0) * px) / 1000 };
  }

  fillText(text: string, x: number, y: number): void {
    const { px, glyphs } = this.glyphs(text);
    const { width } = this.measureText(text);
    let left = x - (this.textAlign === "right" ? width : this.textAlign === "center" ? width / 2 : 0);
    const k = px / 1000;
    for (const [w, d] of glyphs) {
      if (d) this.path(d, `translate(${num(left)} ${num(y)}) scale(${k})`);
      left += w * k;
    }
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    this.parts.push(`<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" fill="${this.fillStyle}"${this.at && ` transform="${this.at}"`}/>`);
  }

  fill(path: unknown): void {
    this.path((path as PathData).d, "");
  }

  private path(d: string, own: string): void {
    const transform = [this.at, own].filter(Boolean).join(" ");
    this.parts.push(`<path d="${d}" fill="${this.fillStyle}"${transform && ` transform="${transform}"`}/>`);
  }

  save(): void { this.saved.push(this.at); }
  restore(): void { this.at = this.saved.pop() ?? ""; }
  translate(x: number, y: number): void { this.at = `${this.at} translate(${num(x)} ${num(y)})`.trim(); }
  scale(x: number, y: number): void { this.at = `${this.at} scale(${x} ${y})`.trim(); }

  toString(): string { return this.parts.join(""); }
}

/** Run a drawing written for a browser canvas and return what it drew. */
export function drawSvg(draw: (ctx: CanvasRenderingContext2D) => void): string {
  const canvas = new SvgCanvas();
  const scope = globalThis as { Path2D?: unknown };
  const before = scope.Path2D;
  scope.Path2D = PathData;
  try {
    draw(canvas as unknown as CanvasRenderingContext2D);
  } finally {
    scope.Path2D = before;
  }
  return canvas.toString();
}
