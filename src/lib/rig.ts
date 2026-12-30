import type { HardwareInfo } from "./api";
import { t } from "./i18n";

// How Home names the machine in one line, and memory sizes as people quote them: RAM and VRAM in
// GiB, the one unit the app uses for files, VRAM and RAM (a 128 GiB kit reads "128 GiB", never
// "137 GB").

/** "NVIDIA GeForce RTX 5090" -> "RTX 5090", "Intel(R) Arc(TM) B580 Graphics" -> "Arc B580". */
export function shortGpu(name: string): string {
  return name
    .replace(/\((R|TM)\)/gi, "")
    .replace(/^(NVIDIA|AMD|Intel)\s+/i, "")
    .replace(/^GeForce\s+/i, "")
    .replace(/\s+Graphics$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** "AMD Ryzen 9 9950X3D 16-Core Processor" -> "Ryzen 9 9950X3D", "13th Gen Intel(R) Core(TM) i7-13700K" -> "Core i7-13700K". */
export function shortCpu(name: string): string {
  return name
    .replace(/\((R|TM)\)/gi, "")
    .replace(/^\d+(st|nd|rd|th) Gen\s+/i, "")
    .replace(/\s+CPU\s+@.*$/i, "")
    .replace(/\s+\d+-Core Processor$/i, "")
    .replace(/\s+Processor$/i, "")
    .replace(/^(AMD|Intel)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** "Windows" + "11 (26300)" -> "Windows 11"; "Darwin" reads "macOS". */
export function osLine(os: string, version: string | null): string {
  const name = /^darwin$/i.test(os) ? "macOS" : os;
  const v = version?.replace(/\s*\(.*\)\s*$/, "").trim();
  return v ? `${name} ${v}` : name;
}

/** Bytes to GiB, as a figure: whole numbers from 10 GiB up, one decimal below. */
export function gib(bytes: number): string {
  const v = bytes / 1024 ** 3;
  return v >= 10 ? v.toFixed(0) : v.toFixed(1);
}

/** MiB (what GPU drivers report) to GiB, one decimal. */
export function gibFromMb(mb: number): string {
  return (mb / 1024).toFixed(1);
}

/**
 * The rig as its parts: GPUs, CPU (unless it is the same chip), memory and OS. Memory says what it
 * is: "RAM", or "unified" on Apple silicon, where the GPU shares it.
 */
export function rigParts(hw: HardwareInfo): string[] {
  const gpus = [...new Set(hw.gpus.filter((g) => g.vendor !== "none").map((g) => shortGpu(g.name)))];
  const cpu = shortCpu(hw.cpu_brand);
  const memory = hw.gpus.some((g) => g.vendor === "apple") ? t("{ram_total_bytes} GiB unified", { ram_total_bytes: gib(hw.ram_total_bytes) }) : `${gib(hw.ram_total_bytes)} GiB RAM`;
  const parts = [gpus.join(" + "), gpus.includes(cpu) ? "" : cpu, memory, osLine(hw.os, hw.os_version)];
  return parts.filter(Boolean);
}

/** The rig in one line, e.g. "RTX 5090 · Ryzen 9 9950X3D · 128 GiB RAM · Windows 11". */
export function rigLine(hw: HardwareInfo): string {
  return rigParts(hw).join(" · ");
}
