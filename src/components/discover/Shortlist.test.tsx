import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { api } from "../../lib/api";
import { previewHub } from "../../lib/previewHub";
import { hubView } from "../../test/fixtures";
import Discover from "../../pages/Discover";
import { choice, publicManifest, Shortlist } from "./Shortlist";

vi.mock("../../lib/api", async orig => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const first = hubView.entries[0];
const second = hubView.entries[1];
const pin = (index = 0, vision = true) => choice(hubView, first, first.quants[index], vision);

describe("Discover evidence and shortlist", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.hubModels).mockImplementation(async filter => previewHub(hubView, filter));
  });
  it("keeps a snapshot across searches, compares actual selected variants and removes one", async () => {
    render(<Discover />);
    await screen.findByRole("heading", { name: first.model.name });
    click("Shortlist Qwen3.8 27B Q8_0");
    fireEvent.click(screen.getByLabelText(/Include vision/));
    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "gpt-oss" } });
    await screen.findByRole("heading", { name: second.model.name });
    click("Shortlist gpt-oss 120B UD-Q4_K_XL");
    const table = within(screen.getByRole("table", { name: "Shortlisted model variants" }));
    expect(table.getByText("Vision projector").closest("tr")).toHaveTextContent("885 MiB");
    expect(table.getByText("Selected GGUF").closest("tr")).toHaveTextContent("Q8_0UD-Q4_K_XL");
    expect(table.getByText("Scored variant").closest("tr")).toHaveTextContent(/Xhigh.*High/);
    fireEvent.click(screen.getByLabelText("Show differences only"));
    expect(table.queryByText("Index version")).toBeNull();
    click("Remove Qwen3.8 27B Q8_0");
    expect(screen.getByText(/Shortlist · 1 of 4/)).toBeVisible();
    click("Clear shortlist");
    expect(screen.queryByRole("region", { name: "Shortlisted model variants" })).toBeNull();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("compares two variants of the same model and reviews only the selected public files", async () => {
    render(<Discover />);
    await screen.findByRole("heading", { name: first.model.name });
    click("Shortlist Qwen3.8 27B UD-Q4_K_XL");
    fireEvent.click(screen.getByLabelText(/Include vision/));
    click("Shortlist Qwen3.8 27B Q8_0");
    click("Review file list");
    const json = (screen.getByLabelText("Shortlist file list") as HTMLTextAreaElement).value;
    const data = JSON.parse(json);
    expect(data.packages.map((p: { files: unknown[] }) => p.files.length)).toEqual([2, 1]);
    expect(json).not.toMatch(/downloaded|vram|inventory|file_name|Users|license|notes|temperature/);
    expect(api.exportSave).not.toHaveBeenCalled();
    click("Save JSON");
    expect(api.exportSave).toHaveBeenCalledWith("anvil-gguf-shortlist.json", expect.any(Blob));
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("keeps raw notes and arbitrary paths out of the portable file list", () => {
    const value = structuredClone(pin());
    value.entry.model.notes = "/private/path";
    value.entry.model.settings.top_p = 0.333;
    expect(publicManifest([value])).not.toMatch(/private|0\.333/);
    value.entry.model.gguf.quants[0].files[0].path = "../private/file.gguf";
    expect(publicManifest([value])).toBeNull();
  });

  it("flags stale selections and refuses cross-version score rows", () => {
    const next = choice(hubView, second, second.quants[0], false);
    next.version = "different";
    next.score = { ...next.score!, index_version: "v9" };
    render(<Shortlist picks={[pin(), next]} remove={vi.fn()} clear={vi.fn()} view={hubView} />);
    expect(screen.getByText(/Catalog changed/)).toBeVisible();
    expect(screen.getByText(/Point comparisons are hidden/)).toBeVisible();
    expect(screen.queryByText("Intelligence index")).toBeNull();
    expect(screen.queryByText("20.1 points")).toBeNull();
  });

  it("screens source links and omits incompatible or missing scores from meters", async () => {
    const data = structuredClone(hubView);
    data.entries[0].model.scores.aa_intelligence!.index_version = "v8";
    data.frontier[0].scores.aa_intelligence = null;
    data.index.url = "https://artificialanalysis.ai.invalid/x";
    vi.mocked(api.hubModels).mockResolvedValueOnce(data);
    render(<Discover />);
    await screen.findByRole("heading", { name: first.model.name });
    fireEvent.click(screen.getByText("Compare intelligence scores"));
    fireEvent.click(screen.getByText("Scores and settings for Qwen3.8 27B"));
    expect(screen.getByText(/Different index version/)).toBeVisible();
    expect(screen.queryByRole("meter", { name: /Qwen3.8|Claude Fable/ })).toBeNull();
    expect(document.querySelector('a[href*=".invalid/"]')).toBeNull();
    const chart = screen.getByRole("region", { name: "Local vs frontier" });
    expect(within(chart).getByRole("meter", { name: "gpt-oss 120B index score" })).toHaveAttribute("aria-valuenow", "3.8");
  });

  it("details GGUF, MLX and the chosen projector without network operations", async () => {
    const data = structuredClone(hubView);
    data.entries[0].model.mlx = [{ repo: "mlx-community/small", label: "4bit", bytes: 6e9, bits: 4, group_size: 64, mode: "affine" }];
    data.entries[0].quants[1].inventory = { state: "conflict", present: [false] };
    vi.mocked(api.hubModels).mockResolvedValueOnce(data);
    render(<Discover />);
    fireEvent.click(await screen.findByText("Formats and files for Qwen3.8 27B"));
    const table = await screen.findByRole("table", { name: /Formats for/ });
    expect(table).toHaveTextContent("4 bits · group 64 · affine");
    const source = within(table).getByRole("link", { name: "mlx-community/small" });
    expect(source).toHaveAttribute("href", "https://huggingface.co/mlx-community/small");
    expect(source).toHaveAttribute("rel", "noreferrer");
    expect(screen.getByText("mmproj-F16.gguf")).toBeVisible();
    fireEvent.change(screen.getByLabelText(/Review files for/), { target: { value: "Q8_0" } });
    expect(screen.getByText(/different sizes, duplicate names/)).toBeVisible();
    expect(screen.getByText("Qwen3.8-27B-Q8_0.gguf")).toBeVisible();
    fireEvent.click(screen.getByLabelText(/Include vision/));
    expect(screen.queryByText("mmproj-F16.gguf")).toBeNull();
    expect(api.hfModelInfo).not.toHaveBeenCalled();
    expect(api.hfFiles).not.toHaveBeenCalled();
    expect(api.hubRefresh).not.toHaveBeenCalled();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });
});
