import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockStorageApi, mockEngineOpsApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), storageApi: mockStorageApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, type FitEstimate, type LibraryFile } from "../../lib/api";
import { GIB } from "../../lib/format";
import Models from "../../pages/Models";
import LibraryBrowser from "./LibraryBrowser";
import { library } from "../../test/fixtures";
import { deferred } from "../../test/deferred";

const first = { ...library[0], size: 12 * GIB, also_at: ["D:\\Linked\\lm-studio\\Qwen3.6-UD-Q4_K_XL.gguf"] };
const other = (file_name: string, size: number): LibraryFile => ({
  ...library[0], file_name, root: "/other", path: "/other/" + file_name, repo: null, size,
});
const split = { ...other("Beta-Q8_0-00001-of-00002.gguf", GIB), model_size: 35 * GIB, shards: 2, shards_expected: 2 };
const partial = { ...other("Beta-Q4_0-00001-of-00003.gguf", GIB), shards: 1, shards_expected: 3 };
const cases = [first, split, partial, ...library.slice(1)];
const estimate: FitEstimate = { total_bytes: 16 * GIB, kv_cache_bytes: 3 * GIB, verdict: "fits_vram", gpu_fraction: 1, vram_bytes: 32 * GIB };

async function browse(files = cases) {
  vi.mocked(api.libraryScan).mockResolvedValueOnce(files);
  render(<Models />);
  await screen.findByText(first.file_name);
}

describe("local GGUF library", () => {
  beforeEach(() => vi.clearAllMocks());

  it("searches multiple terms across linked names and repos, shows the subset size and recovers from no matches", async () => {
    await browse();
    const search = screen.getByRole("searchbox", { name: "Search local GGUFs" });
    await userEvent.type(search, "LM-studio Unsloth");
    expect(screen.getByText(first.file_name)).toBeVisible();
    expect(screen.queryByText(split.file_name)).toBeNull();
    expect(screen.getByText(/1 of 3 models · 12.0 GiB/)).toBeVisible();
    await userEvent.type(search, " other");
    expect(screen.getByText("No matching GGUFs")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText(split.file_name)).toBeVisible();
    expect(api.hfSearch).not.toHaveBeenCalled();
    expect(api.fitEstimate).not.toHaveBeenCalled();
  });

  it("sorts by whole model bytes and combines quant, status and disk limit", async () => {
    await browse();
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    await userEvent.selectOptions(screen.getByLabelText("Sort GGUFs"), "largest");
    expect(screen.getAllByRole("button", { name: /^Beta/ })[0]).toHaveTextContent(split.file_name);
    await userEvent.selectOptions(screen.getByLabelText("Quantization"), "Q8_0");
    await userEvent.type(screen.getByLabelText("Max size (GiB)"), "34");
    expect(screen.getByText("No matching GGUFs")).toBeVisible();
    await userEvent.clear(screen.getByLabelText("Max size (GiB)"));
    expect(screen.getByText(split.file_name)).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText("Quantization"), "");
    await userEvent.selectOptions(screen.getByLabelText("File status"), "incomplete");
    expect(screen.getByText(partial.file_name)).toBeVisible();
    expect(screen.queryByText(split.file_name)).toBeNull();
  });

  it("screens complete weights for GPU fit without reading model headers", async () => {
    await browse();
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    await userEvent.selectOptions(screen.getByLabelText("Estimated fit"), "offload");
    expect(screen.getByText(split.file_name)).toBeVisible();
    expect(screen.queryByText(first.file_name)).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText("Estimated fit"), "fits");
    expect(screen.getByText(first.file_name)).toBeVisible();
    expect(screen.queryByText(partial.file_name)).toBeNull();
    expect(api.ggufInfo).not.toHaveBeenCalled();
  });

  it("holds a filtered shortlist, excludes missing parts and never exceeds four models", async () => {
    await browse([...cases, other("One.gguf", 1), other("Two.gguf", 2), other("Three.gguf", 3)]);
    await userEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(screen.queryByLabelText("Compare " + partial.file_name)).toBeNull();
    await userEvent.click(screen.getByLabelText("Compare " + first.file_name));
    await userEvent.type(screen.getByRole("searchbox"), "Beta");
    await userEvent.click(screen.getByLabelText("Compare " + split.file_name));
    expect(screen.getByRole("button", { name: "Compare 2 models" })).toBeEnabled();
    await userEvent.clear(screen.getByRole("searchbox"));
    await userEvent.click(screen.getByLabelText("Compare One.gguf"));
    await userEvent.click(screen.getByLabelText("Compare Two.gguf"));
    expect(screen.getByLabelText("Compare Three.gguf")).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Remove " + first.file_name + " from comparison" }));
    expect(screen.getByLabelText("Compare Three.gguf")).toBeEnabled();
    expect(api.ggufInfo).not.toHaveBeenCalled();
  });

  it("compares at the same context and cache, handles late estimates and keeps paths out of copied notes", async () => {
    const user = userEvent.setup();
    await browse();
    const slow = deferred<FitEstimate>();
    vi.mocked(api.fitEstimate)
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(estimate)
      .mockResolvedValueOnce(estimate)
      .mockResolvedValueOnce({ ...estimate, total_bytes: 40 * GIB, verdict: "partial_offload" });
    await user.click(screen.getByRole("button", { name: "Compare" }));
    await user.click(screen.getByLabelText("Compare " + first.file_name));
    await user.click(screen.getByLabelText("Compare " + split.file_name));
    await user.click(screen.getByRole("button", { name: "Compare 2 models" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.selectOptions(dialog.getByLabelText("KV cache"), "q8_0");
    expect(await dialog.findByText("8.0 GiB over")).toBeVisible();
    expect(dialog.getByText("+24.0 GiB")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Set reference" }));
    expect(dialog.getByText("−24.0 GiB")).toBeVisible();
    expect(api.fitEstimate).toHaveBeenCalledWith(first.path, 32768, "q8_0");
    expect(api.fitEstimate).toHaveBeenCalledWith(split.path, 32768, "q8_0");
    await act(async () => slow.resolve({ ...estimate, total_bytes: 99 * GIB }));
    expect(dialog.queryByText("99.0 GiB")).toBeNull();
    await user.click(dialog.getByRole("button", { name: "Copy estimates" }));
    const report = await navigator.clipboard.readText();
    expect(report).toContain("q8_0");
    expect(report).toContain(split.file_name);
    expect(report).not.toMatch(/C:|Linked|\/other|unsloth/);
    expect(api.hfModelInfo).not.toHaveBeenCalled();
    expect(api.engineLaunch).not.toHaveBeenCalled();
  });

  it("dismisses a comparison if a refreshed file disappears and ignores late copy confirmations", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockReturnValueOnce(pending.promise);
    const renderList = (models: LibraryFile[]) => <LibraryBrowser models={models} disks={[]} budget={null} selectedPath={null} onSelect={vi.fn()} />;
    const extra = other("extra.gguf", GIB);
    const { rerender } = render(renderList([first, split, extra]));
    await user.click(screen.getByRole("button", { name: "Compare" }));
    await user.click(screen.getByLabelText("Compare " + first.file_name));
    await user.click(screen.getByLabelText("Compare " + split.file_name));
    await user.click(screen.getByRole("button", { name: "Compare 2 models" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Copy estimates" }));
    expect(write).toHaveBeenCalledOnce();
    await user.selectOptions(dialog.getByLabelText("Context"), "8192");
    await act(async () => pending.resolve());
    expect(dialog.queryByText("Copied without paths")).toBeNull();
    write.mockRestore();
    rerender(renderList([first, extra]));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByLabelText("Compare extra.gguf"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the other column when a header or fit fails and warns about exceeding training", async () => {
    await browse();
    vi.mocked(api.ggufInfo).mockRejectedValueOnce(new Error("gone"));
    vi.mocked(api.fitEstimate).mockResolvedValueOnce(null);
    await userEvent.click(screen.getByRole("button", { name: "Compare" }));
    await userEvent.click(screen.getByLabelText("Compare " + first.file_name));
    await userEvent.click(screen.getByLabelText("Compare " + split.file_name));
    await userEvent.click(screen.getByRole("button", { name: "Compare 2 models" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText("Header unavailable")).toBeVisible();
    expect(await dialog.findByText("Estimate unavailable")).toBeVisible();
    await userEvent.selectOptions(dialog.getByLabelText("Context"), "524288");
    expect(await dialog.findByText("Above trained context")).toBeVisible();
    await waitFor(() => expect(api.fitEstimate).toHaveBeenCalledWith(split.path, 524288, "f16"));
  });
});
