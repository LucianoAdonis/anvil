import { describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useTauriEvent } from "./useTauriEvent";

describe("useTauriEvent", () => {
  it("unsubscribes a listener that resolves after the component is gone", async () => {
    const off = vi.fn();
    let resolve!: (fn: () => void) => void;
    const subscribe = vi.fn(() => new Promise<() => void>((r) => { resolve = r; }));
    const h = renderHook(() => useTauriEvent(subscribe, () => {}));
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalled());
    h.unmount();
    resolve(off);
    await vi.waitFor(() => expect(off).toHaveBeenCalledTimes(1));
  });

  it("calls the latest handler without subscribing again", async () => {
    let emit!: (e: number) => void;
    const subscribe = vi.fn((cb: (e: number) => void) => { emit = cb; return Promise.resolve(() => {}); });
    const seen: string[] = [];
    const h = renderHook(({ tag }) => useTauriEvent(subscribe, (e: number) => seen.push(`${tag}${e}`)), { initialProps: { tag: "a" } });
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
    h.rerender({ tag: "b" });
    emit(1);
    expect(seen).toEqual(["b1"]);
    expect(subscribe).toHaveBeenCalledTimes(1);
    h.unmount();
    emit(2);
    expect(seen).toEqual(["b1"]);
  });
});
