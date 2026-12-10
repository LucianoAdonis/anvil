import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

import { api } from "../../lib/api";
import * as f from "../../test/fixtures";
import RouterPanel from "./RouterPanel";

describe("llama.cpp router panel", () => {
  beforeEach(() => {
    vi.mocked(api.routerStatus).mockResolvedValue(f.routerStatus);
  });

  it("shows the one URL and each profile by name with its state", async () => {
    render(<RouterPanel />);
    expect(await screen.findByText("http://127.0.0.1:9931/v1")).toBeInTheDocument();
    const table = screen.getByRole("table");
    const qwen = within(table).getByText("qwen-32k").closest("tr")!;
    expect(within(qwen).getByText("qwen 32k")).toBeInTheDocument();
    expect(within(qwen).getByText("loaded")).toBeInTheDocument();
    expect(within(table).getByText("llama.cpp cache")).toBeInTheDocument();
    expect(within(table).getByText("failed")).toBeInTheDocument();
    expect(screen.getByText(/CUDA_VISIBLE_DEVICES/)).toBeInTheDocument();
  });

  it("loads and unloads models", async () => {
    render(<RouterPanel />);
    const table = await screen.findByRole("table");
    const gemma = within(table).getByText("gemma-fast").closest("tr")!;
    await userEvent.click(within(gemma).getByRole("button", { name: /load/i }));
    expect(api.routerLoad).toHaveBeenCalledWith("gemma-fast");
    expect(await screen.findByText(/Loading "gemma-fast"/)).toBeInTheDocument();
    const qwen = within(table).getByText("qwen-32k").closest("tr")!;
    await userEvent.click(within(qwen).getByRole("button", { name: /unload/i }));
    expect(api.routerUnload).toHaveBeenCalledWith("qwen-32k");
  });

  it("offers Start router when it is not running", async () => {
    vi.mocked(api.routerStatus).mockResolvedValue({ ...f.routerStatus, running: false, base_url: null, models: f.routerStatus.models.map((m) => ({ ...m, state: "unloaded" })) });
    render(<RouterPanel />);
    await userEvent.click(await screen.findByRole("button", { name: /start router/i }));
    expect(api.routerStart).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText(/answers on http:\/\/127.0.0.1:9931\/v1/)).toBeInTheDocument());
  });

  it("says when the build has no router mode", async () => {
    vi.mocked(api.routerStatus).mockResolvedValue({ ...f.routerStatus, supported: false, running: false, base_url: null, models: [] });
    render(<RouterPanel />);
    expect(await screen.findByText(/no router mode/)).toBeInTheDocument();
  });
});
