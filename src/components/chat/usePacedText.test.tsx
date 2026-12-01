import { describe, it, expect, vi, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { usePacedText } from "./usePacedText";

describe("usePacedText", () => {
  afterEach(() => vi.useRealTimers());

  it("grows at the pace, catches up with a finished reply and reports it once caught up", () => {
    vi.useFakeTimers();
    const onDone = vi.fn();
    const text = "x".repeat(100);
    const { result, rerender } = renderHook(({ t, done, tps }) => usePacedText(t, tps, 4, done, onDone), { initialProps: { t: "", done: false, tps: 10 } });
    expect(result.current.text).toBe("");
    rerender({ t: text, done: false, tps: 10 });
    act(() => vi.advanceTimersByTime(1000));
    // 10 tok/s at 4 characters a token: about 40 characters after a second.
    expect(result.current.text.length).toBeGreaterThanOrEqual(36);
    expect(result.current.text.length).toBeLessThanOrEqual(44);
    expect(result.current.revealing).toBe(true);
    expect(result.current.behind).toBeGreaterThan(0);
    rerender({ t: text, done: true, tps: 10 });
    expect(onDone).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(2000));
    expect(result.current.text).toBe(text);
    expect(onDone).toHaveBeenCalled();
  });

  it("pace 0 shows everything, and switching to 0 (Show all) shows the rest at once", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ tps }) => usePacedText("hello world", tps, 4, false), { initialProps: { tps: 1 } });
    expect(result.current.text).toBe("");
    rerender({ tps: 0 });
    expect(result.current.text).toBe("hello world");
    expect(result.current.revealing).toBe(false);
  });
});
