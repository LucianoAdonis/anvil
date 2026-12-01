// The macOS GPU memory limit on Apple Silicon, as numbers in GB. Same rules as anvil-core
// `gpu_limit.rs` (estimated_default_mb, suggested_reserve_mb, suggested_limit_mb), shared by the
// Hardware page's GPU limit card and the Speed simulator.

/** The macOS default GPU limit: two thirds of RAM up to 16 GB, three quarters above. */
export function defaultGpuLimitGb(ramGb: number): number {
  return ramGb <= 16 ? (ramGb * 2) / 3 : ramGb * 0.75;
}

/** RAM to leave for macOS when raising the limit: a quarter below 32 GB, otherwise the larger of
 * 8 GB and a fifth. null for 8 GB Macs, where raising it is not advised. */
export function gpuReserveGb(ramGb: number): number | null {
  if (ramGb <= 8.5) return null;
  if (ramGb < 32) return ramGb / 4;
  return Math.max(8, ramGb / 5);
}

/** The limit Anvil suggests raising to (whole GB), never below the default. */
export function raisedGpuLimitGb(ramGb: number): number {
  const reserve = gpuReserveGb(ramGb);
  const def = defaultGpuLimitGb(ramGb);
  if (reserve == null) return def;
  return Math.max(def, Math.floor(ramGb - reserve));
}
