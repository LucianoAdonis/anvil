import { describe, it, expect } from "vitest";
import { hardware } from "../test/fixtures";
import { gib, gibFromMb, osLine, rigLine, shortCpu, shortGpu } from "./rig";

describe("rig line", () => {
  it("shortens GPU and CPU names to what people say", () => {
    expect(shortGpu("NVIDIA GeForce RTX 5090")).toBe("RTX 5090");
    expect(shortGpu("AMD Radeon RX 7900 XTX")).toBe("Radeon RX 7900 XTX");
    expect(shortGpu("Intel(R) Arc(TM) B580 Graphics")).toBe("Arc B580");
    expect(shortCpu("AMD Ryzen 9 9950X3D 16-Core Processor")).toBe("Ryzen 9 9950X3D");
    expect(shortCpu("13th Gen Intel(R) Core(TM) i7-13700K")).toBe("Core i7-13700K");
    expect(shortCpu("Intel(R) Core(TM) i7-8700 CPU @ 3.20GHz")).toBe("Core i7-8700");
    expect(shortCpu("Apple M4 Max")).toBe("Apple M4 Max");
  });

  it("names the OS with its version but not the build", () => {
    expect(osLine("Windows", "11 (26300)")).toBe("Windows 11");
    expect(osLine("Darwin", "15.2")).toBe("macOS 15.2");
    expect(osLine("Linux", null)).toBe("Linux");
  });

  it("quotes memory in binary gigabytes", () => {
    expect(gib(137_438_953_472)).toBe("128");
    expect(gib(8 * 1024 ** 3)).toBe("8.0");
    expect(gibFromMb(32607)).toBe("31.8");
  });

  it("puts the rig on one line, without repeating an Apple chip", () => {
    expect(rigLine(hardware)).toBe("RTX 5090 · Ryzen 9 9950X3D · 128 GiB RAM · Windows 11");
    const mac = { ...hardware, os: "Darwin", os_version: "15.2", cpu_brand: "Apple M4 Max", ram_total_bytes: 64 * 1024 ** 3, gpus: [{ ...hardware.gpus[0], name: "Apple M4 Max", vendor: "apple" as const }] };
    expect(rigLine(mac)).toBe("Apple M4 Max · 64 GiB unified · macOS 15.2");
  });
});
