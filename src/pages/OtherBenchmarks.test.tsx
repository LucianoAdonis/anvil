import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import { setIntent } from "../lib/intents";
import OtherBenchmarks from "./OtherBenchmarks";

describe("Other benchmarks", () => {
  beforeEach(() => vi.clearAllMocks());

  it("starts with the tools for this computer's system", async () => {
    render(<OtherBenchmarks />);
    expect(await screen.findByRole("group", { name: "CrystalDiskMark" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "AmorphousDiskMark" })).not.toBeInTheDocument();
  });

  it("links to the project's own site outside the app", async () => {
    render(<OtherBenchmarks />);
    const link = await screen.findByRole("link", { name: "Open the Cinebench 2026 website" });
    expect(link).toHaveAttribute("href", "https://www.maxon.net/en/cinebench");
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("switches system, and shows everything under All", async () => {
    render(<OtherBenchmarks />);
    await userEvent.click(await screen.findByRole("button", { name: "macOS" }));
    expect(screen.getByRole("group", { name: "AmorphousDiskMark" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Stability" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getByRole("group", { name: "CrystalDiskMark" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "AmorphousDiskMark" })).toBeInTheDocument();
  });

  it("shows everything when the system cannot be read", async () => {
    vi.mocked(api.appInfo).mockRejectedValueOnce(new Error("no"));
    render(<OtherBenchmarks />);
    expect(await screen.findByRole("group", { name: "KDiskMark" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "CrystalDiskMark" })).toBeInTheDocument();
  });

  it("searches, and offers matches for other systems", async () => {
    render(<OtherBenchmarks />);
    await userEvent.type(await screen.findByRole("searchbox"), "ssd");
    expect(screen.getAllByRole("group", { name: /DiskMark/ })).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("1 match, 2 more for other systems");
    await userEvent.click(screen.getByRole("button", { name: "Show all systems" }));
    expect(screen.getAllByRole("group", { name: /DiskMark/ })).toHaveLength(3);
    await userEvent.clear(screen.getByRole("searchbox"));
    await userEvent.type(screen.getByRole("searchbox"), "zzzz");
    expect(screen.getByText("No tool matches")).toBeInTheDocument();
  });

  it("opens on the tool the command palette asked for", async () => {
    setIntent("other-benchmarks", "tool:macmon");
    render(<OtherBenchmarks />);
    expect(await screen.findByRole("group", { name: "macmon" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toHaveValue("macmon");
  });

  it("enlarges a screenshot and links a card to GitHub", async () => {
    render(<OtherBenchmarks />);
    expect(await screen.findByRole("link", { name: /LocalScore on GitHub/ })).toHaveAttribute("href", "https://github.com/cjpais/LocalScore");
    await userEvent.click(screen.getByRole("button", { name: "Enlarge the Memtest86+ screenshot" }));
    expect(screen.getByRole("dialog", { name: "Memtest86+" })).toBeInTheDocument();
  });
});
