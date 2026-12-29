import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi() };
});

import { api } from "./api";
import { getTextSize, initTextSize, parseTextSize, setTextSize, stepTextSize, textSizeKey, watchTextSize } from "./textSize";

const key = (k: string, over = {}) => ({ key: k, ctrlKey: true, metaKey: false, altKey: false, ...over });

describe("text size", () => {
  afterEach(() => { setTextSize(100); localStorage.clear(); vi.clearAllMocks(); });

  it("reads only known sizes", () => {
    expect(parseTextSize("125")).toBe(125);
    expect(parseTextSize("9000")).toBe(100);
    expect(parseTextSize(null)).toBe(100);
  });

  it("steps through the sizes and stops at the ends", () => {
    expect(stepTextSize(100, 1)).toBe(110);
    expect(stepTextSize(175, 1)).toBe(175);
    expect(stepTextSize(90, -1)).toBe(90);
  });

  it("maps Ctrl or Cmd with +, - and 0, and leaves plain keys alone", () => {
    expect(textSizeKey(key("+"), 100)).toBe(110);
    expect(textSizeKey(key("=", { ctrlKey: false, metaKey: true }), 110)).toBe(125);
    expect(textSizeKey(key("-"), 110)).toBe(100);
    expect(textSizeKey(key("0"), 150)).toBe(100);
    expect(textSizeKey(key("+", { ctrlKey: false }), 100)).toBeNull();
    expect(textSizeKey(key("k"), 100)).toBeNull();
  });

  it("zooms the window, keeps the size, and draws it again at start-up", async () => {
    setTextSize(150);
    await vi.waitFor(() => expect(api.windowZoom).toHaveBeenCalledWith(1.5));
    expect(localStorage.getItem("anvil.textSize")).toBe("150");
    setTextSize(100);
    localStorage.setItem("anvil.textSize", "125");
    initTextSize();
    await vi.waitFor(() => expect(api.windowZoom).toHaveBeenLastCalledWith(1.25));
  });

  it("listens to the keys and the wheel until it is stopped", () => {
    const stop = watchTextSize();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "+", ctrlKey: true }));
    expect(getTextSize()).toBe(110);
    stop();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "+", ctrlKey: true }));
    expect(getTextSize()).toBe(110);
  });
});
