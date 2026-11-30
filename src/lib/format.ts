// Small formatting helpers shared by pages.

export function bytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function tps(n: number | null | undefined): string {
  return n == null || !Number.isFinite(n) ? "n/a" : n.toFixed(1);
}

export function seconds(n: number | null | undefined): string {
  return n == null || !Number.isFinite(n) ? "n/a" : `${n.toFixed(2)} s`;
}

export function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return JSON.stringify(e);
}

/** "0.3.31" becomes "v0.3.31"; build tags such as "b11541" stay as they are. */
export function version(v: string): string {
  return /^\d/.test(v) ? `v${v}` : v;
}

/** The quantization tag in a GGUF file name, such as Q4_K_M or UD-Q4_K_XL. */
export function quantOf(fileName: string): string | null {
  const m = fileName.match(/(?:UD-)?(?:IQ\d_[A-Z0-9_]+|Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32)/i);
  return m ? m[0].toUpperCase() : null;
}
