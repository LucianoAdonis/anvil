import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { watchFirstFrame } from "./startup";

vi.mock("./api", async () => {
  const { mockApi } = await import("../test/mockApi");
  return { api: mockApi() };
});

describe("Mac startup window", () => {
  let frame: FrameRequestCallback;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frame = callback;
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("requests activation once only if the first frame stays blocked", () => {
    watchFirstFrame();
    vi.advanceTimersByTime(499);
    expect(api.recoverStartupWindow).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5000);
    expect(api.recoverStartupWindow).toHaveBeenCalledTimes(1);
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
  });

  it.each(["frame", "focus", "visibilitychange"])("disarms after %s even if the user switches away", (event) => {
    watchFirstFrame();
    if (event === "frame") frame(100);
    else if (event === "focus") window.dispatchEvent(new Event(event));
    else document.dispatchEvent(new Event(event));
    vi.advanceTimersByTime(1000);
    expect(api.recoverStartupWindow).not.toHaveBeenCalled();
  });

  it.each(["visible", "focused", "other platform"])("never arms for a %s launch", (condition) => {
    if (condition === "visible") vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    if (condition === "focused") vi.mocked(document.hasFocus).mockReturnValue(true);
    if (condition === "other platform") vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    watchFirstFrame();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(api.recoverStartupWindow).not.toHaveBeenCalled();
  });

  it("checks visibility again if the event has not arrived yet", () => {
    watchFirstFrame();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.advanceTimersByTime(1000);
    expect(api.recoverStartupWindow).not.toHaveBeenCalled();
  });
});
