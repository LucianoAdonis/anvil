import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { Markdown } from "./Markdown";

describe("Markdown", () => {
  it("shows text in angle brackets instead of dropping it", () => {
    const { container } = render(<Markdown text={"Use Vec<T> or Option<String>, and <b>this</b>.\n\n<div>block</div>"} />);
    expect(container.textContent).toContain("Vec<T>");
    expect(container.textContent).toContain("Option<String>");
    expect(container.textContent).toContain("<div>block</div>");
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("div.md div")).toBeNull();
  });
});
