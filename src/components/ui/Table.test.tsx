import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TableWrap } from "./Table";

afterEach(() => vi.unstubAllGlobals());

it("adds keyboard access and edge cues only while columns or rows are hidden", () => {
  const disconnect = vi.fn();
  let measure = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(cb: () => void) { measure = cb; }
    observe() {}
    disconnect = disconnect;
  });
  const { unmount } = render(<TableWrap><table aria-label="Runs"><tbody><tr><td>Example</td></tr></tbody></table></TableWrap>);
  const frame = screen.getByRole("table").parentElement!;
  expect(frame).not.toHaveAttribute("tabindex");
  const size = (width: number, height: number) => {
    Object.defineProperties(frame, {
      clientWidth: { value: 300, configurable: true }, scrollWidth: { value: width, configurable: true },
      clientHeight: { value: 100, configurable: true }, scrollHeight: { value: height, configurable: true },
    });
    measure();
  };
  size(600, 100);
  expect(screen.getByRole("group", { name: /Runs.*horizontal/ })).toHaveAttribute("tabindex", "0");
  expect(frame).toHaveClass("more-right");
  expect(frame).not.toHaveClass("more-left");
  frame.scrollLeft = 300;
  fireEvent.scroll(frame);
  expect(frame).toHaveClass("more-left");
  expect(frame).not.toHaveClass("more-right");
  frame.scrollLeft = 0;
  size(300, 180);
  expect(frame).toHaveAccessibleName(/up and down/);
  expect(frame).not.toHaveClass("more-right");
  size(300, 100);
  expect(frame).not.toHaveAttribute("tabindex");
  expect(screen.queryByRole("group")).toBeNull();
  unmount();
  expect(disconnect).toHaveBeenCalled();
});
