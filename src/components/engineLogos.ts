// Official engine logos (src/assets/engines/<kind>.svg|png). Provenance, licences and trademark
// notes: docs/ENGINE-LOGOS.md. Engines without a usable logo keep their monogram tile.
const files = import.meta.glob("../assets/engines/*.{svg,png}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

const LOGOS: Record<string, string> = {};
for (const [path, url] of Object.entries(files)) {
  const kind = path.split("/").pop()!.replace(/\.(svg|png)$/, "");
  LOGOS[kind] = url;
}

/** Wide wordmarks that need more room than a square mark. */
const WIDE = new Set(["mlxlm"]);

export function engineLogo(kind: string): { url: string; wide: boolean } | null {
  const url = LOGOS[kind];
  return url ? { url, wide: WIDE.has(kind) } : null;
}
