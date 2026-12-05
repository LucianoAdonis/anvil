import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockBuildsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), buildsApi: mockBuildsApi() };
});

import { api, buildsApi } from "../lib/api";
import { buildView } from "../test/fixtures";
import Builds from "./Builds";

const card = async (name: string) => (await screen.findByRole("heading", { name })).closest("article") as HTMLElement;

describe("Your build", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the matched tier, budget and the community-report notice", async () => {
    render(<Builds />);
    expect(await screen.findByRole("heading", { name: "32 GB GPU" })).toBeInTheDocument();
    expect(screen.getByText("Your tier")).toBeInTheDocument();
    expect(screen.getByText(/matches the 32 GB GPU tier/)).toBeInTheDocument();
    expect(screen.getByText(/none of them were measured by Anvil/)).toBeInTheDocument();
    expect(buildsApi.buildView).toHaveBeenCalledWith(null);
  });

  it("recommends a full-GPU model and an offload model with labelled speed ranges", async () => {
    render(<Builds />);
    const full = await card("Runs fully on the GPU");
    expect(within(full).getByRole("heading", { name: buildView.plan.full_gpu!.name })).toBeInTheDocument();
    expect(within(full).getByText("measured on Anvil's reference PC")).toBeInTheDocument();
    const off = await card("With RAM offload");
    expect(within(off).getByRole("heading", { name: buildView.plan.offload!.name })).toBeInTheDocument();
    expect(within(off).getByText(/^About 31% in GPU memory$/)).toBeInTheDocument();
    expect(within(off).getByText(/--n-cpu-moe/)).toBeInTheDocument();
    expect(within(off).getByText(/Decode .* tok\/s/)).toBeInTheDocument();
  });

  it("downloads every shard of a pick and sends Benchmark this to the Benchmarks page", async () => {
    const navigate = vi.fn();
    render(<Builds onNavigate={navigate} />);
    const off = await card("With RAM offload");
    const pick = buildView.plan.offload!;
    await userEvent.click(within(off).getByRole("button", { name: `Download ${pick.name} ${pick.quant}` }));
    await waitFor(() => expect(api.downloadEnqueue).toHaveBeenCalledTimes(pick.files.length));
    expect(api.downloadEnqueue).toHaveBeenCalledWith(expect.objectContaining({ repo: pick.repo, path: pick.files[0] }));
    expect(await within(off).findByText("Downloaded")).toBeInTheDocument();
    await userEvent.click(within(off).getByRole("button", { name: `Benchmark ${pick.name}` }));
    expect(navigate).toHaveBeenCalledWith("benchmarks");
  });

  it("lists the tier's reports with sources and the upgrade", async () => {
    render(<Builds />);
    await screen.findByRole("heading", { name: "32 GB GPU" });
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("row").length).toBe(buildView.tier.reports.length + 1);
    expect(within(table).getAllByRole("link")[0]).toHaveAttribute("href", buildView.tier.reports[0].source_url);
    expect(screen.getByRole("heading", { name: /What an upgrade unlocks: Two GPUs, 48 GB/ })).toBeInTheDocument();
  });

  it("browses another tier from the picker", async () => {
    render(<Builds />);
    await screen.findByRole("heading", { name: "32 GB GPU" });
    await userEvent.selectOptions(screen.getByLabelText("Build tier"), "gpu-8gb");
    await waitFor(() => expect(buildsApi.buildView).toHaveBeenLastCalledWith("gpu-8gb"));
  });
});
