import { describe, expect, it } from "vitest";
import type { HardwareReading, ResourceReport } from "./api";
import { previewCheck } from "./previewCheck";

describe("fixture-only hardware checks", () => {
  it("replicates the Rust limit semantics, excludes names and keeps unmeasured counters unknown", () => {
    const a = previewCheck({ action: "read", programs: true }) as HardwareReading;
    const b = previewCheck({ action: "read", programs: false }) as HardwareReading;
    const sample = { ...a.snapshot, available_mib: 12288 };
    const samples = [sample, { ...b.snapshot, available_mib: null }, { ...b.snapshot, available_mib: 9216 }];
    const query = { samples, reference: 0, card: 0, limits: { ram: 12, cpu: 1.2 } };
    const report = previewCheck({ action: "review", query }) as ResourceReport;
    expect(report.checks).toEqual(["met", "unknown", "missed"]);
    expect(report.series[0]).toMatchObject({ metric: "ram", low: 9, high: 12, delta: -3, values: [12, null, 9] });
    expect(report.redacted).not.toMatch(/\.exe|RTX|Ryzen|Windows|pid/);
    expect(JSON.parse(report.redacted).samples[0].activity.high_impact).toBe(1);
  });

  it("never treats a Mac GPU cap as free memory", () => {
    const a = previewCheck({ action: "read", programs: false }, true) as HardwareReading;
    expect(a.snapshot.adapters[0]).toMatchObject({ shared: true, free_mib: null });
    expect(a.findings).toEqual([]);
    expect(a.snapshot.activity).toBeNull();
  });

  it("applies the desktop bounds and excludes any extra fields from portable snapshots", () => {
    const a = previewCheck({ action: "read", programs: true }) as HardwareReading;
    const tagged = { ...a.snapshot, private: "/Users/private", activity: { ...a.snapshot.activity!, name: "private process" } };
    const query = { samples: [tagged], reference: 0, card: 0, limits: {} };
    expect((previewCheck({ action: "review", query }) as ResourceReport).redacted).not.toMatch(/private/);
    for (const changes of [
      { samples: [] }, { reference: 1 }, { card: 1 }, { samples: Array(13).fill(tagged) },
      { samples: [tagged, { ...tagged, ram_mib: 1 }] }, { limits: { load: 101 } }, { limits: { battery: 1 } },
    ]) {
      expect(() => previewCheck({ action: "review", query: { ...query, ...changes } })).toThrow();
    }
  });
});
