import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { preflight } = await import("../../test/fixtures");
  return { ...(await orig<typeof import("../../lib/api")>()), preflightApi: { check: vi.fn().mockResolvedValue(preflight) } };
});

import { preflightApi } from "../../lib/api";
import Preflight from "./Preflight";

describe("Preflight", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists heavy programs with why they matter, and never offers to close them", async () => {
    render(<Preflight engine="lmstudio" />);
    expect(await screen.findByText("LOP-Win64-Shipping.exe")).toBeInTheDocument();
    expect(preflightApi.check).toHaveBeenCalledWith("lmstudio");
    expect(screen.getByText("Close programs first")).toBeInTheDocument();
    expect(screen.getByText(/8\.0 GB VRAM/)).toBeInTheDocument();
    expect(screen.getByText("Game")).toBeInTheDocument();
    expect(screen.getByText(/Anvil only reports these/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /close|kill|end/i })).not.toBeInTheDocument();
  });

  it("checks again on request", async () => {
    render(<Preflight engine={null} />);
    await screen.findByText("chrome.exe");
    await userEvent.click(screen.getByRole("button", { name: /check again/i }));
    await waitFor(() => expect(preflightApi.check).toHaveBeenCalledTimes(2));
  });

  it("says when the machine is ready", async () => {
    vi.mocked(preflightApi.check).mockResolvedValueOnce({ findings: [], other_vram_bytes: 0, total_cpu_pct: 3, summary: "Nothing heavy is running. Good conditions for a benchmark." });
    render(<Preflight engine={null} />);
    expect(await screen.findByText("Ready")).toBeInTheDocument();
  });
});
