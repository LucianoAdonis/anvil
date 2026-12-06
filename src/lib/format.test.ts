import { describe, it, expect } from "vitest";
import { bytes, gib, gibFromMib } from "./format";

describe("memory units", () => {
  it("shows file sizes, VRAM and RAM in one binary unit, labelled GiB", () => {
    expect(bytes(22_853_663_008)).toBe("21.3 GiB");
    expect(bytes(32 * 1024 ** 3)).toBe("32.0 GiB");
    expect(bytes(128 * 1024 ** 3)).toBe("128 GiB");
    expect(bytes(512 * 1024 ** 2)).toBe("512 MiB");
    expect(bytes(1536)).toBe("1.5 KiB");
    expect(bytes(2 * 1024 ** 4)).toBe("2.0 TiB");
    expect(bytes(0)).toBe("0 B");
    expect(bytes(Number.NaN)).toBe("0 B");
  });

  it("converts GPU MiB and bytes to the same GiB numbers", () => {
    expect(gibFromMib(32607)).toBe("31.8");
    expect(gib(32607 * 1024 ** 2)).toBe("31.8");
    expect(gib(137 * 1024 ** 3, 0)).toBe("137");
  });
});
