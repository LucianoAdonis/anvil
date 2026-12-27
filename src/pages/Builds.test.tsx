import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockBuildsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), buildsApi: mockBuildsApi() };
});

import { api, buildsApi } from "../lib/api";
import { buildView } from "../test/fixtures";
import { deferred } from "../test/deferred";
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

  it("requests every shard at its listed size without marking downloads complete", async () => {
    const navigate = vi.fn();
    render(<Builds onNavigate={navigate} />);
    const off = await card("With RAM offload");
    const pick = buildView.plan.offload!;
    await userEvent.click(within(off).getByRole("button", { name: `Download ${pick.name} ${pick.quant}` }));
    await waitFor(() => expect(api.downloadEnqueue).toHaveBeenCalledTimes(pick.files.length));
    expect(api.downloadEnqueue).toHaveBeenCalledWith(expect.objectContaining({ repo: pick.repo, path: pick.files[0] }));
    expect(vi.mocked(api.downloadEnqueue).mock.calls.map(([req]) => req.size)).toEqual(pick.file_bytes);
    expect(await within(off).findByText(/4 requested · 0 already present/)).toBeVisible();
    expect(within(off).queryByText("Downloaded")).toBeNull();
    await userEvent.click(within(off).getByRole("button", { name: `Benchmark ${pick.name}` }));
    expect(navigate).toHaveBeenCalledWith("benchmarks");
  });

  it("reports duplicate transfers and existing files as separate states", async () => {
    vi.mocked(api.downloadEnqueue).mockRejectedValueOnce(new Error("file is already in the download queue"))
      .mockRejectedValueOnce(new Error("file is already in the library"));
    render(<Builds />);
    const off = await card("With RAM offload");
    await userEvent.click(within(off).getByRole("button", { name: /^Download / }));
    expect(await within(off).findByText(/2 requested · 1 already present · 1 already queued/)).toBeVisible();
    expect(within(off).queryByText("Downloaded")).toBeNull();
  });

  it("shows partial acceptance and never sends an invented average shard size", async () => {
    const view = structuredClone(buildView);
    view.plan.offload!.file_bytes = [];
    vi.mocked(buildsApi.buildView).mockResolvedValueOnce(view);
    const submit = vi.mocked(api.downloadEnqueue);
    const real = submit.getMockImplementation()!;
    submit.mockImplementationOnce(real).mockRejectedValueOnce(new Error("Insufficient space"));
    render(<Builds />);
    const off = await card("With RAM offload");
    await userEvent.click(within(off).getByRole("button", { name: /^Download / }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Requests accepted so far · 1");
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls.map(([req]) => req.size)).toEqual([null, null]);
    expect(within(off).getByRole("button", { name: /^Download / })).toBeEnabled();
  });

  it("does not keep a previous tier's reports visible while its replacement is pending", async () => {
    const pending = deferred<typeof buildView>();
    vi.mocked(buildsApi.buildView).mockResolvedValueOnce(buildView).mockReturnValueOnce(pending.promise);
    render(<Builds />);
    await userEvent.click(await screen.findByRole("button", { name: "Review evidence" }));
    await userEvent.selectOptions(screen.getByLabelText("Build tier"), "gpu-8gb");
    expect(screen.queryByRole("region", { name: "Build evidence" })).toBeNull();
    pending.reject(new Error("Tier unavailable"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Tier unavailable");
    expect(screen.queryByRole("region", { name: "Build evidence" })).toBeNull();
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
