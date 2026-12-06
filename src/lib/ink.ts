// Text colour for a coloured tile, such as an engine or tool monogram. Brand colours range from
// deep blues to bright oranges, so white letters fail on some of them; this picks whichever of
// white or near-black ink has the higher WCAG contrast on the tile.

export const INK_LIGHT = "#ffffff";
export const INK_DARK = "#121316";

/** WCAG relative luminance of a `#rgb` or `#rrggbb` colour, or null for anything else. */
export function luminance(color: string): number | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two luminances, from 1 to 21. */
export function contrastRatio(a: number, b: number): number {
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/** The ink that reads best on a tile of `color`: white unless near-black contrasts more. */
export function inkOn(color: string): string {
  const tile = luminance(color);
  if (tile == null) return INK_LIGHT;
  return contrastRatio(tile, luminance(INK_DARK)!) > contrastRatio(tile, 1) ? INK_DARK : INK_LIGHT;
}
