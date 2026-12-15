import { describe, it, expect } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { appendCapped, useLineBuffer } from "./lineBuffer";

describe("line buffer", () => {
  it("keeps the last lines only", () => {
    expect(appendCapped(["a", "b"], ["c", "d"], 3)).toEqual(["b", "c", "d"]);
    const same = ["a"];
    expect(appendCapped(same, [], 3)).toBe(same);
  });

  it("batches pushes into one update and resets", async () => {
    const h = renderHook(() => useLineBuffer(3));
    expect(h.result.current[0]).toBeNull();
    act(() => {
      for (const l of ["1", "2", "3", "4"]) h.result.current[1](l);
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    expect(h.result.current[0]).toBe("2\n3\n4");
    act(() => h.result.current[2](["x"]));
    expect(h.result.current[0]).toBe("x");
    act(() => h.result.current[2](null));
    expect(h.result.current[0]).toBeNull();
  });
});
