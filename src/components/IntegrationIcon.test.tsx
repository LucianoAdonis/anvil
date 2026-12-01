import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import IntegrationIcon, { integrationLogo } from "./IntegrationIcon";

describe("IntegrationIcon", () => {
  it("falls back to the monogram tile when the tool has no logo file", () => {
    expect(integrationLogo("no-such-tool")).toBeNull();
    render(<IntegrationIcon id="no-such-tool" name="Some Tool" monogram="ST" color="#336699" size={30} />);
    const tile = screen.getByRole("img", { name: "ST icon" });
    expect(tile).toHaveTextContent("ST");
    expect(tile.getAttribute("width")).toBe("30");
  });
});
