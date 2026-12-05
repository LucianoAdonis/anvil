import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import catalog from "../../../data/tools.json";
import ToolServerIcon, { toolLogo } from "./ToolServerIcon";

describe("ToolServerIcon", () => {
  it("shows the project's logo when a file exists", () => {
    expect(toolLogo("github")).not.toBeNull();
    render(<ToolServerIcon id="github" name="GitHub" />);
    expect(screen.getByRole("img", { name: "GitHub logo" }).querySelector("img")).not.toBeNull();
  });

  it("shows a glyph for function servers and a monogram for restricted brands", () => {
    render(<ToolServerIcon id="filesystem" name="Filesystem" />);
    expect(screen.getByRole("img", { name: "Filesystem icon" })).toHaveClass("tool-glyph");
    render(<ToolServerIcon id="brave-search" name="Brave Search" />);
    expect(screen.getByRole("img", { name: "Br icon" })).toHaveTextContent("Br");
  });

  it("gives an unknown server its initials", () => {
    render(<ToolServerIcon id="no-such-server" name="Weather Tools (community)" />);
    expect(screen.getByRole("img", { name: "WT icon" })).toBeInTheDocument();
  });

  it("gives every catalog server a mark that is not the generic fallback", () => {
    for (const s of catalog.servers) {
      const { container, unmount } = render(<ToolServerIcon id={s.id} name={s.name} />);
      const fallback = container.querySelector("stop[stop-color='#5b6475']");
      expect(fallback, s.id).toBeNull();
      unmount();
    }
  });
});
