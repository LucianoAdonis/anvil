import { describe, it, expect } from "vitest";
import { bytes, date, dateTime, errorText, gib, gibFromMib, num } from "./format";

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

describe("local dates and numbers", () => {
  it("shows a UTC timestamp on the local day, in the locale's format", () => {
    // 01:30 UTC on the 16th is still the 15th at 22:30 in Santiago (UTC-3).
    const iso = "2026-12-16T01:30:00+00:00";
    const local = new Date(iso);
    expect(date(iso, "en-US")).toBe(new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(local));
    expect(dateTime(iso, "es-CL")).toBe(new Intl.DateTimeFormat("es-CL", { dateStyle: "medium", timeStyle: "short" }).format(local));
  });

  it("keeps a date-only string on its day and leaves junk alone", () => {
    expect(date("2026-12-01", "en-US")).toBe("Dec 1, 2026");
    expect(date("soon", "en-US")).toBe("soon");
    expect(date(null)).toBe("");
  });

  it("groups numbers by locale", () => {
    expect(num(32768, "en-US")).toBe("32,768");
    expect(num(32768, "de-DE")).toBe("32.768");
    expect(num(null)).toBe("n/a");
  });
});

describe("error text", () => {
  it("drops the name Rust gives the kind of error", () => {
    expect(errorText("invalid input: the name is taken")).toBe("the name is taken");
    expect(errorText(new Error("http error: 404"))).toBe("http error: 404");
  });
});
