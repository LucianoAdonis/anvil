import { describe, it, expect } from "vitest";
import { buildParts, flaggedKinds, gpuShape } from "./pcParts";
import * as f from "../../test/fixtures";

describe("PC view parts", () => {
  it("sizes known cards and falls back to a 2.5-slot, 30 cm card", () => {
    expect(gpuShape("NVIDIA GeForce RTX 5090")).toEqual({ lengthCm: 30.4, slots: 2 });
    expect(gpuShape("NVIDIA GeForce RTX 4090")).toEqual({ lengthCm: 31, slots: 3 });
    expect(gpuShape("Some Future GPU")).toEqual({ lengthCm: 30, slots: 2.5 });
  });

  it("builds the reference PC: four sticks, the GPU, NVMe drives and the PSU", () => {
    const parts = buildParts(f.hardware, f.hardwareAdvice.details, f.storageView.drives, f.hardwareAdvice.suggestions);
    const ram = parts.filter((p) => p.kind === "ram");
    expect(ram).toHaveLength(4);
    expect(parts.some((p) => p.kind === "ram_empty")).toBe(false);
    expect(ram[0].detail).toBe("32 GB, DDR5, 4800 MT/s");
    const gpu = parts.find((p) => p.kind === "gpu")!;
    expect(gpu.label).toBe("NVIDIA GeForce RTX 5090");
    expect(gpu.size[0]).toBe(30.4);
    expect(gpu.flagged).toBe(true); // model_offloads points at the GPU
    expect(ram[0].flagged).toBe(true); // RAM below its rating
    expect(parts.find((p) => p.kind === "psu")!.flagged).toBe(true); // Balanced plan
    expect(parts.find((p) => p.kind === "board")!.label).toContain("X870E");
    const nvme = f.storageView.drives.filter((d) => d.bus === "nvme").length;
    expect(parts.filter((p) => p.kind === "m2")).toHaveLength(Math.min(nvme, 4));
  });

  it("shows empty slots as ghosts and leaves good news unflagged", () => {
    const details = { ...f.hardwareAdvice.details, memory: f.hardwareAdvice.details.memory.slice(0, 2) };
    const parts = buildParts(f.hardware, details, [], f.hardwareAdviceMac.suggestions);
    expect(parts.filter((p) => p.kind === "ram_empty")).toHaveLength(2);
    expect(parts.some((p) => p.flagged)).toBe(false);
    expect(flaggedKinds(f.hardwareAdviceMac.suggestions).size).toBe(0);
  });

  it("draws a Mac as one chip package with unified memory", () => {
    const parts = buildParts(f.hardwareMac, f.hardwareAdviceMac.details, [], []);
    expect(parts.map((p) => p.kind)).toEqual(["board", "soc"]);
    expect(parts[1].detail).toBe("14 cores, 48 GB unified memory");
  });
});
