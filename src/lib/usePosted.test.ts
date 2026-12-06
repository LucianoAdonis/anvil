import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { usePosted } from "./usePosted";

describe("usePosted", () => {
  it("flags only ids that arrive after the first list", () => {
    const { result, rerender } = renderHook(({ ids }) => usePosted(ids), { initialProps: { ids: [] as string[] } });
    rerender({ ids: ["a", "b"] });
    expect(result.current.size).toBe(0);
    act(() => rerender({ ids: ["c", "a", "b"] }));
    expect([...result.current]).toEqual(["c"]);
  });
});
