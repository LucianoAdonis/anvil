// Pure helpers for the macOS GPU memory limit card (the numbers come from anvil-core gpu_limit.rs).
import { gpuReserveGb } from "../../lib/macGpu";

/** Whole GB from MB, one decimal when it is not whole. */
export function gbText(mb: number): string {
  const gb = mb / 1024;
  return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
}

/** The smallest reserve Anvil lets the user pick without a strong warning: a quarter of RAM below
 * 32 GB, otherwise the larger of 8 GB and a fifth of RAM (same rule as gpu_limit::suggested_reserve_mb). */
export function safeReserveMb(ramMb: number): number {
  return Math.floor((gpuReserveGb(ramMb / 1024) ?? ramMb / 1024 / 4) * 1024);
}

export type LimitCheck = { level: "ok" | "warn" | "bad" | "invalid"; message: string };

/** What happens if the GPU limit is set to `gb`: under the current limit, a safe raise, a risky
 * one (less than the safe reserve left), or one that leaves under 4 GB for macOS. */
export function checkLimit(gb: number, ramMb: number, currentMb: number): LimitCheck {
  if (!Number.isFinite(gb) || gb <= 0) return { level: "invalid", message: "Type a size in GB." };
  const mb = Math.round(gb * 1024);
  if (mb >= ramMb) return { level: "invalid", message: `This Mac has ${gbText(ramMb)} of memory; the limit has to stay below that.` };
  const left = ramMb - mb;
  if (left < 4 * 1024) return { level: "bad", message: `Leaves ${gbText(left)} for macOS and every other app. Expect freezes and possibly a forced restart.` };
  if (left < safeReserveMb(ramMb)) return { level: "warn", message: `Leaves ${gbText(left)} for macOS. Anvil suggests leaving at least ${gbText(safeReserveMb(ramMb))}; close other apps before loading a large model.` };
  if (mb <= currentMb) return { level: "ok", message: `Not higher than the current limit (${gbText(currentMb)}); it would not help larger models.` };
  return { level: "ok", message: `Leaves ${gbText(left)} for macOS and other apps.` };
}

/** `sudo sysctl iogpu.wired_limit_mb=<MB>` for a size in GB (rounded to whole MB). */
export function raiseCommand(gb: number): string {
  return `sudo sysctl iogpu.wired_limit_mb=${Math.round(gb * 1024)}`;
}
