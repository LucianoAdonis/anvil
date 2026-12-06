import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { preflight } = await import("../../test/fixtures");
  return { ...(await orig<typeof import("../../lib/api")>()), preflightApi: { check: vi.fn().mockResolvedValue(preflight) } };
});

import { preflightApi } from "../../lib/api";
import Preflight from "./Preflight";
import { preflightView } from "./preflightLogic";
import * as f from "../../test/fixtures";

describe("Preflight", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists heavy programs with why they matter, and never offers to close them", async () => {
    render(<Preflight tested={["lmstudio"]} />);
    expect(await screen.findByText("LOP-Win64-Shipping.exe")).toBeInTheDocument();
    // One scan for every engine: the selected engine is set aside on the page, not in the scan.
    expect(preflightApi.check).toHaveBeenCalledWith(null);
    expect(screen.getByText("Close programs first")).toBeInTheDocument();
    expect(screen.getByText(/8\.0 GiB VRAM/)).toBeInTheDocument();
    expect(screen.getByText("Game")).toBeInTheDocument();
    expect(screen.getByText(/Anvil only reports these/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /close|kill|end/i })).not.toBeInTheDocument();
  });

  it("does not scan again when the tested engines change", async () => {
    const { rerender } = render(<Preflight tested={["lmstudio"]} />);
    await screen.findByText("LOP-Win64-Shipping.exe");
    rerender(<Preflight tested={["strata", "ollama"]} />);
    rerender(<Preflight tested={["llamacpp"]} />);
    expect(preflightApi.check).toHaveBeenCalledTimes(1);
  });

  it("checks again on request", async () => {
    render(<Preflight tested={[]} />);
    await screen.findByText("chrome.exe");
    await userEvent.click(screen.getByRole("button", { name: /check again/i }));
    await waitFor(() => expect(preflightApi.check).toHaveBeenCalledTimes(2));
  });

  it("folds the list to one line when nothing would likely change the results", async () => {
    vi.mocked(preflightApi.check).mockResolvedValueOnce({ ...f.preflight, findings: [f.preflight.findings[1]] });
    render(<Preflight tested={[]} />);
    expect(await screen.findByText("Minor noise")).toBeInTheDocument();
    expect(screen.queryByText("chrome.exe")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /show 1/i }));
    expect(screen.getByText("chrome.exe")).toBeInTheDocument();
  });

  it("says when the machine is ready", async () => {
    vi.mocked(preflightApi.check).mockResolvedValueOnce({ findings: [], other_vram_bytes: 0, total_cpu_pct: 3, summary: "Nothing heavy is running. Good conditions for a benchmark." });
    render(<Preflight tested={[]} />);
    expect(await screen.findByText("Ready")).toBeInTheDocument();
  });

  it("sets aside the servers of the engines being tested, and only those", async () => {
    const strata = { pid: 7, name: "strata.exe", kind: "llm_server" as const, cpu_pct: 2, ram_bytes: 2e9, vram_bytes: 20e9, reason: "Another model server holds GPU memory.", impact: "high" as const };
    const ollama = { ...strata, pid: 8, name: "ollama.exe" };
    vi.mocked(preflightApi.check).mockResolvedValueOnce({ ...f.preflight, findings: [strata, ollama] });
    render(<Preflight tested={["strata"]} />);
    expect(await screen.findByText("ollama.exe")).toBeInTheDocument();
    expect(screen.getByText(/Set aside as the engine being tested \(Strata\): strata\.exe/)).toBeInTheDocument();
    const v = preflightView({ ...f.preflight, findings: [strata, ollama] }, ["strata", "ollama"]);
    expect(v.findings).toHaveLength(0);
    expect(v.label).toBe("Ready");
  });
});
