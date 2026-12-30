// The parts of the procedural PC view (issue #18), built from what Anvil detected. Pure, so the
// layout is tested without WebGL; PcView3D draws these boxes and the 2D fallback lists them.
//
// Units are centimetres in a case seen from the open side: x to the right (front of the case is
// +x), y up, z out of the motherboard towards the viewer. The board is an ATX plate (30.5 x 24.4).

import type { AdvicePart, HardwareInfo, MachineDetails, StorageDrive, UpgradeSuggestion } from "../../lib/api";
import { t } from "../../lib/i18n";

export type PartKind = "case" | "board" | "cpu" | "ram" | "ram_empty" | "gpu" | "m2" | "sata" | "psu" | "soc";

export interface PcPart {
  id: string;
  kind: PartKind;
  label: string;
  /** One line under the label: size, speed, live numbers. */
  detail: string;
  /** Centre of the box, in cm. */
  position: [number, number, number];
  size: [number, number, number];
  /** An advisor rule points at this part. */
  flagged: boolean;
}

export interface GpuShape {
  lengthCm: number;
  slots: number;
}

/** Card length and slot width by model name; the default is a 2.5-slot, 30 cm card. */
export function gpuShape(name: string): GpuShape {
  const n = name.toUpperCase();
  if (/RTX\s*5090/.test(n)) return { lengthCm: 30.4, slots: 2 }; // Founders Edition
  if (/RTX\s*4090/.test(n)) return { lengthCm: 31, slots: 3 };
  if (/RTX\s*(5080|4080)/.test(n)) return { lengthCm: 30.4, slots: 3 };
  if (/RTX\s*(3090|3080)/.test(n)) return { lengthCm: 31.3, slots: 3 };
  if (/RTX\s*(5070|4070)/.test(n)) return { lengthCm: 24.2, slots: 2 };
  if (/RTX\s*(5060|4060|3060)/.test(n)) return { lengthCm: 20, slots: 2 };
  if (/RX\s*7900/.test(n)) return { lengthCm: 28.7, slots: 3 };
  if (/RX\s*9070/.test(n)) return { lengthCm: 28, slots: 3 };
  if (/A2000|A4000|LAPTOP/.test(n)) return { lengthCm: 17, slots: 1 };
  return { lengthCm: 30, slots: 2.5 };
}

const GB = 1024 ** 3;
const gb = (b: number) => `${Math.round(b / GB)} GB`;

const PART_OF_KIND: Record<AdvicePart, PartKind[]> = {
  gpu: ["gpu", "soc"],
  driver: ["gpu"],
  memory: ["ram", "ram_empty", "soc"],
  power: ["psu", "soc"],
};

/** Every part that a warning or info suggestion points at. */
export function flaggedKinds(suggestions: UpgradeSuggestion[]): Set<PartKind> {
  const out = new Set<PartKind>();
  for (const s of suggestions) {
    if (s.level === "good") continue;
    for (const k of PART_OF_KIND[s.part] ?? []) out.add(k);
  }
  return out;
}

function ramSlots(details: MachineDetails | null): { label: string; detail: string; empty: boolean }[] {
  const mods = details?.memory ?? [];
  const slots = Math.max(details?.memory_slots ?? 0, mods.length, 2);
  const out = mods.map((m) => ({
    label: m.slot || t("Memory"),
    detail: [gb(m.size_bytes), m.kind, m.configured_mts ? t("{configured_mts} MT/s", { configured_mts: m.configured_mts }) : null].filter(Boolean).join(", "),
    empty: false,
  }));
  for (let i = out.length; i < slots; i++) out.push({ label: t("Empty slot"), detail: t("Free for another module"), empty: true });
  return out.slice(0, 8);
}

/** Lay the detected parts out in a stylised ATX case, or as one chip package on a Mac. */
export function buildParts(hw: HardwareInfo, details: MachineDetails | null, drives: StorageDrive[], suggestions: UpgradeSuggestion[]): PcPart[] {
  const flagged = flaggedKinds(suggestions);
  const apple = hw.gpus.some((g) => g.vendor === "apple");
  if (apple || details?.soldered_memory) {
    const mem = details?.memory.reduce((a, m) => a + m.size_bytes, 0) || hw.ram_total_bytes;
    return [
      { id: "board", kind: "board", label: t("Logic board"), detail: hw.cpu_brand, position: [0, 0, 0], size: [26, 18, 0.2], flagged: false },
      {
        id: "soc",
        kind: "soc",
        label: hw.cpu_brand || t("Apple silicon"),
        detail: t("{cpu_cores} cores, {mem} unified memory", { cpu_cores: hw.cpu_cores, mem: gb(mem) }),
        position: [0, 0, 0.5],
        size: [5, 5, 0.8],
        flagged: flagged.has("soc"),
      },
      ...drives.slice(0, 2).map((d, i): PcPart => ({
        id: `drive-${i}`,
        kind: "m2",
        label: d.model,
        detail: gb(d.size_bytes),
        position: [8, -4 + i * 3, 0.3],
        size: [5, 2, 0.3],
        flagged: false,
      })),
    ];
  }

  const parts: PcPart[] = [
    { id: "case", kind: "case", label: t("Case"), detail: "", position: [0, 0, -0.6], size: [46, 46, 0.4], flagged: false },
    { id: "board", kind: "board", label: details?.board ?? t("Motherboard"), detail: "", position: [-2, 6, 0], size: [24.4, 30.5, 0.2], flagged: false },
    {
      id: "cpu",
      kind: "cpu",
      label: hw.cpu_brand || "CPU",
      detail: t("{cpu_cores} cores, {cpu_threads} threads", { cpu_cores: hw.cpu_cores, cpu_threads: hw.cpu_threads }),
      position: [-4, 13, 3.5],
      size: [12, 12, 7],
      flagged: false,
    },
  ];

  // RAM to the right of the CPU, standing up.
  ramSlots(details).forEach((r, i) => {
    parts.push({
      id: `ram-${i}`,
      kind: r.empty ? "ram_empty" : "ram",
      label: r.label,
      detail: r.detail,
      position: [4.5 + i * 1.1, 13, 2.2],
      size: [0.7, 13.3, 4.2],
      flagged: !r.empty && flagged.has("ram") || r.empty && flagged.has("ram_empty") && (details?.memory.length ?? 0) < 2,
    });
  });

  // GPUs below the CPU, card length along x from the rear bracket.
  hw.gpus.forEach((g, i) => {
    const s = gpuShape(g.name);
    const thick = s.slots * 2.03;
    const live = [g.vram_total_mb ? `${(g.vram_total_mb / 1024).toFixed(0)} GB VRAM` : null, g.vram_used_mb != null ? t("{vram_used_mb} GB in use", { vram_used_mb: (g.vram_used_mb / 1024).toFixed(1) }) : null, g.temperature_c != null ? `${g.temperature_c} °C` : null];
    parts.push({
      id: `gpu-${i}`,
      kind: "gpu",
      label: g.name,
      detail: live.filter(Boolean).join(", "),
      position: [-14 + s.lengthCm / 2, 0 - i * 8, thick / 2 + 0.6],
      size: [s.lengthCm, 12, thick],
      flagged: flagged.has("gpu"),
    });
  });

  // Drives: NVMe on the board between CPU and GPU, SATA and others in the front bay.
  const nvme = drives.filter((d) => d.bus === "nvme").slice(0, 4);
  nvme.forEach((d, i) => {
    parts.push({
      id: `m2-${i}`,
      kind: "m2",
      label: d.model,
      detail: [gb(d.size_bytes), d.link?.current_gen ? t("PCIe Gen{current_gen}", { current_gen: d.link.current_gen }) : null, d.attachment !== "unknown" ? d.attachment === "cpu" ? t("CPU lanes") : t("chipset lanes") : null].filter(Boolean).join(", "),
      position: [-6 + (i % 2) * 9, 6.5 - Math.floor(i / 2) * 11, 0.4],
      size: [8, 2.2, 0.35],
      flagged: false,
    });
  });
  drives.filter((d) => d.bus !== "nvme" && d.bus !== "virtual").slice(0, 3).forEach((d, i) => {
    parts.push({
      id: `sata-${i}`,
      kind: "sata",
      label: d.model,
      detail: [gb(d.size_bytes), d.media === "hdd" ? t("hard drive") : d.media === "ssd" ? "SSD" : null, d.bus.toUpperCase()].filter(Boolean).join(", "),
      position: [17, -10 + i * 3, 5],
      size: [7, 1, 10],
      flagged: false,
    });
  });

  parts.push({ id: "psu", kind: "psu", label: t("Power supply"), detail: details?.power.plan_name ? t("Power plan: {plan_name}", { plan_name: details.power.plan_name }) : "", position: [-10, -17, 4.3], size: [15, 8.6, 14], flagged: flagged.has("psu") });
  return parts;
}

/** WebGL available? jsdom and some locked-down machines have none. */
export function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    const gl = (c.getContext("webgl2") || c.getContext("webgl")) as WebGLRenderingContext | null;
    // Give the test context back at once: browsers cap the live WebGL contexts per page.
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return !!gl;
  } catch {
    return false;
  }
}
