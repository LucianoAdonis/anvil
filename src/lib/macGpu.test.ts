import { describe, it, expect } from "vitest";
import { defaultGpuLimitGb, gpuReserveGb, raisedGpuLimitGb } from "./macGpu";
import { gpuBudget, SIM } from "./simulator";

describe("macOS GPU limit (same rule as gpu_limit.rs)", () => {
  it("defaults to two thirds up to 16 GB, three quarters above", () => {
    expect(defaultGpuLimitGb(16)).toBeCloseTo(10.67, 2);
    expect(defaultGpuLimitGb(24)).toBe(18);
    expect(defaultGpuLimitGb(36)).toBe(27);
    expect(defaultGpuLimitGb(64)).toBe(48);
  });

  it("raises to RAM minus the reserve, whole GB, never below the default", () => {
    expect(gpuReserveGb(8)).toBeNull();
    expect(raisedGpuLimitGb(8)).toBeCloseTo(5.33, 2);
    expect(raisedGpuLimitGb(16)).toBe(12);
    expect(raisedGpuLimitGb(24)).toBe(18);
    expect(raisedGpuLimitGb(32)).toBe(24);
    expect(raisedGpuLimitGb(64)).toBe(51);
    expect(raisedGpuLimitGb(128)).toBe(102);
  });

  it("is what the simulator uses for Macs", () => {
    const mac = SIM.machines.find((m) => m.id === "m4-max-40c-128gb")!;
    expect(gpuBudget(mac)).toEqual([96, 102]);
  });
});
