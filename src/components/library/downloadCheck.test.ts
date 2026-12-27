import { describe, it, expect } from "vitest";
import { hardware, hardwareMac } from "../../test/fixtures";
import type { Disk, HfFile } from "../../lib/api";
import { budgetOf, diskFor, downloadWarning, fitLabel, missingParts, modelSizeOf, projectorOf, quantFor, quantOptions } from "./downloadCheck";

const GIB = 1024 ** 3;
const pc = budgetOf(hardware);
const roomy: Disk = { name: "SSD", mount: "C:\\", kind: "SSD", total_bytes: 4000 * GIB, available_bytes: 1000 * GIB };

describe("download check", () => {
  it("reads the budget like anvil-core and fits like catalog::fit_label", () => {
    expect(pc.vramBytes).toBe(32607 * 1024 * 1024);
    expect(pc.unified).toBe(false);
    expect(budgetOf(hardwareMac).unified).toBe(true);
    expect(fitLabel(63 * GIB, 0, 90 * GIB)).toBe("offload");
    expect(fitLabel(63 * GIB + 1, 0, 90 * GIB)).toBe("too_big");
    const gb = 1e9;
    expect(fitLabel(10 * gb, 12 * gb, 32 * gb)).toBe("fits");
    expect(fitLabel(12 * gb, 12 * gb, 32 * gb)).toBe("tight");
    expect(fitLabel(20 * gb, 8 * gb, 32 * gb)).toBe("offload");
    expect(fitLabel(80 * gb, 8 * gb, 32 * gb)).toBe("too_big");
    expect(fitLabel(3 * gb, 0, 16 * gb)).toBe("offload");
  });

  it("finds the drive a path is on", () => {
    const disks: Disk[] = [roomy, { ...roomy, mount: "D:\\", available_bytes: 5 * GIB }, { ...roomy, mount: "/", available_bytes: 1 }, { ...roomy, mount: "/home", available_bytes: 2 }];
    expect(diskFor(disks, "C:/Users/me/Anvil/models")?.mount).toBe("C:\\");
    expect(diskFor(disks, "d:\\models")?.mount).toBe("D:\\");
    expect(diskFor(disks, "/home/me/Anvil/models")?.mount).toBe("/home");
    expect(diskFor(disks, "E:/x")).toBeNull();
  });

  it("asks before a model that spills to RAM, with the size, the VRAM, the cost and a smaller quant", () => {
    const others = [
      { key: "q4", label: "UD-Q4_K_XL", bytes: 22.1e9, fit: "fits" as const },
      { key: "q2", label: "Q2_K", bytes: 12e9, fit: "fits" as const },
      { key: "q8", label: "Q8_0", bytes: 37e9, fit: "offload" as const },
    ];
    const w = downloadWarning({ name: "Qwen3.6 35B A3B Q8_0", bytes: 37e9, fit: "offload", budget: pc, disk: roomy, others })!;
    expect(w.title).toBe("CPU offload likely");
    expect(w.reasons).toEqual(["Qwen3.6 35B A3B Q8_0 is 34.5 GiB. The GPU memory budget is 31.8 GiB. Part of the model may run on the CPU, slowing replies."]);
    expect(w.smaller?.label).toBe("UD-Q4_K_XL");
  });

  it("asks before a model that cannot run here, and says so", () => {
    const w = downloadWarning({ name: "Huge Model Q2_K", bytes: 200e9, fit: "too_big", budget: pc, disk: roomy })!;
    expect(w.title).toBe("Likely too large");
    expect(w.reasons[0]).toBe("Huge Model Q2_K is 186 GiB. That exceeds the estimated limit of 31.8 GiB for the GPU plus 70% of 128 GiB RAM.");
    expect(w.smaller).toBeNull();
  });

  it("asks when the file is larger than the free disk, keeping the backend's spare", () => {
    const small: Disk = { ...roomy, available_bytes: 20 * GIB };
    const w = downloadWarning({ name: "Qwen3.6 UD-Q4_K_XL", bytes: 19 * GIB, fit: "fits", budget: pc, disk: small, others: [{ key: "q3", label: "Q3_K_M", bytes: 15 * GIB, fit: "fits" }] })!;
    expect(w.title).toBe("Not enough disk space");
    expect(w.reasons[0]).toBe("It needs 19.0 GiB on C:\\, which has 20.0 GiB free, and Anvil keeps 2.0 GiB spare: the download will not start until there is room.");
    expect(w.smaller?.label).toBe("Q3_K_M");
  });

  it("stays out of the way when the model fits", () => {
    expect(downloadWarning({ name: "x", bytes: 5e9, fit: "fits", budget: pc, disk: roomy })).toBeNull();
    expect(downloadWarning({ name: "x", bytes: 30e9, fit: "tight", budget: pc, disk: roomy })).toBeNull();
    expect(downloadWarning({ name: "x", bytes: 5e9, fit: null, budget: null, disk: null })).toBeNull();
  });

  it("counts split models whole", () => {
    const files: HfFile[] = [
      { path: "Q4/m-Q4_K_M-00001-of-00002.gguf", size: 30e9, sha256: null, quant: "Q4_K_M" },
      { path: "Q4/m-Q4_K_M-00002-of-00002.gguf", size: 10e9, sha256: null, quant: "Q4_K_M" },
      { path: "m-Q2_K.gguf", size: 15e9, sha256: null, quant: "Q2_K" },
      { path: "mmproj-F16.gguf", size: 1e9, sha256: null, quant: "F16" },
    ];
    expect(modelSizeOf(files, "Q4/m-Q4_K_M-00002-of-00002.gguf")).toBe(40e9);
    const q = quantOptions(files, pc);
    expect(q.map((x) => [x.label, x.bytes, x.fit, x.key, x.files.length])).toEqual([
      ["Q4_K_M", 40e9, "offload", "Q4/m-Q4_K_M-00001-of-00002.gguf", 2],
      ["Q2_K", 15e9, "fits", "m-Q2_K.gguf", 1],
    ]);
    expect(quantFor(q, "Q4/m-Q4_K_M-00002-of-00002.gguf")?.label).toBe("Q4_K_M");
    // Listed second part first: still summed and keyed by the first part.
    expect(quantOptions([files[1], files[0]], pc)[0].key).toBe("Q4/m-Q4_K_M-00001-of-00002.gguf");
  });

  it("picks the F16 projector and finds missing split parts", () => {
    const file = (path: string): HfFile => ({ path, size: 1, sha256: null, quant: null });
    expect(projectorOf([file("a-Q4_K_M.gguf"), file("mmproj-F32.gguf"), file("mmproj-F16.gguf"), file("mmproj-BF16.gguf")])?.path).toBe("mmproj-F16.gguf");
    expect(projectorOf([file("a-Q4_K_M.gguf")])).toBeNull();
    const repo = [file("Q4/Big-Q4_K_M-00001-of-00003.gguf"), file("Q4/Big-Q4_K_M-00002-of-00003.gguf"), file("Q4/Big-Q4_K_M-00003-of-00003.gguf"), file("Big-Q8_0-00002-of-00002.gguf")];
    expect(missingParts("Big-Q4_K_M-00001-of-00003.gguf", ["Big-Q4_K_M-00001-of-00003.gguf", "Big-Q4_K_M-00003-of-00003.gguf"], repo).map((f) => f.path)).toEqual(["Q4/Big-Q4_K_M-00002-of-00003.gguf"]);
    expect(missingParts("plain.gguf", [], repo)).toEqual([]);
  });
});
