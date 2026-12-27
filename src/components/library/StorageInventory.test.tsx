import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockStorageApi, mockEngineOpsApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), storageApi: mockStorageApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, type LibraryFile } from "../../lib/api";
import { GIB } from "../../lib/format";
import { library } from "../../test/fixtures";
import Models from "../../pages/Models";
import StorageInventory from "./StorageInventory";

function shard(root: string, part: number, extras: Partial<LibraryFile> = {}): LibraryFile {
  const file_name = `Big-Q8_0-${String(part).padStart(5, "0")}-of-00004.gguf`;
  return { ...library[0], root, repo: "x/y", file_name, path: root + "/x/y/" + file_name,
    extra_shard: part > 1, size: GIB, shards: 2, shards_expected: 4, ...extras };
}

describe("local GGUF storage inventory", () => {
  beforeEach(() => vi.clearAllMocks());

  it("counts each physical file once per scanned root including projectors, secondary shards and hard links", async () => {
    const files = [shard("/m", 1, { model_size: 2 * GIB, also_at: ["/linked/Big.gguf"] }), shard("/m", 2),
      { ...library[1], root: "/m", size: GIB }, shard("/other", 4)];
    render(<StorageInventory files={files} onSelect={vi.fn()} />);
    const inventory = screen.getByRole("region", { name: "GGUF storage by folder" });
    expect(inventory).toHaveTextContent("4.0 GiB");
    expect(inventory).toHaveTextContent("3.0 GiB");
    expect(inventory).toHaveTextContent("1.0 GiB in projectors");
    expect(inventory).toHaveTextContent("1 linked path");
    expect(within(inventory).queryByText("/linked")).toBeNull();
    await userEvent.click(within(inventory).getByText("/m"));
    await userEvent.click(within(inventory).getByRole("button", { name: "Show mmproj-F16.gguf in folder" }));
    expect(api.revealPath).toHaveBeenCalledWith(files[2].path);
  });

  it("shows missing part ranges within each folder, with a repair route only for primary files", async () => {
    const select = vi.fn();
    const files = [shard("/m", 1), shard("/m", 4), shard("/other", 2), shard("/other", 3)];
    render(<StorageInventory files={files} onSelect={select} />);
    const problems = within(screen.getByRole("region", { name: "Incomplete split models" }));
    expect(problems.getByText("Missing parts 2–3")).toBeVisible();
    expect(problems.getByText("Missing parts 1, 4")).toBeVisible();
    expect(problems.getByText(/first part is missing/)).toBeVisible();
    await userEvent.click(problems.getByRole("button", { name: "Open in Library" }));
    expect(select).toHaveBeenCalledWith(files[0].path);
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
    expect(api.libraryRemove).not.toHaveBeenCalled();
  });

  it("counts a linked shard next to a primary and handles failure to reveal a path", async () => {
    const linked = shard("/m", 2);
    const files = [shard("/m", 1), shard("/other", 2, { also_at: [linked.path] }), shard("/m", 3), shard("/m", 4)];
    vi.mocked(api.revealPath).mockRejectedValueOnce(new Error("drive offline"));
    render(<StorageInventory files={files} onSelect={vi.fn()} />);
    const problems = within(screen.getByRole("region", { name: "Incomplete split models" }));
    expect(problems.queryByRole("button", { name: "Open in Library" })).toBeNull();
    await userEvent.click(problems.getByRole("button", { name: "Show in folder" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("drive offline");
  });

  it("distinguishes scan failure from an empty library, retries and clears vanished selections", async () => {
    vi.mocked(api.libraryScan)
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce([library[0]])
      .mockRejectedValueOnce(new Error("drive disconnected"))
      .mockResolvedValueOnce([]);
    render(<Models />);
    expect(await screen.findByRole("alert")).toHaveTextContent("unavailable");
    expect(screen.queryByText("No models in your library")).toBeNull();
    const refresh = screen.getByRole("button", { name: "Refresh library" });
    await userEvent.click(refresh);
    await userEvent.click(await screen.findByText(library[0].file_name));
    expect(await screen.findByRole("button", { name: "Run " + library[0].file_name })).toBeEnabled();
    await userEvent.click(refresh);
    expect(await screen.findByRole("alert")).toHaveTextContent("drive disconnected");
    expect(screen.getByRole("button", { name: "Run " + library[0].file_name })).toBeEnabled();
    await userEvent.click(refresh);
    expect(await screen.findByText("No models in your library")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Run " + library[0].file_name })).toBeNull();
  });

  it("rechecks the exact same path when a split is completed without fetching its inferred repo", async () => {
    const first = shard("/private", 1);
    vi.mocked(api.libraryScan).mockResolvedValueOnce([first]).mockResolvedValueOnce([{ ...first, shards: 4, model_size: 4 * GIB }]);
    render(<Models />);
    await userEvent.click(await screen.findByText(first.file_name));
    expect(await screen.findByText(/cannot load/)).toBeVisible();
    expect(api.fitEstimate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    expect(await screen.findByRole("button", { name: "Run " + first.file_name })).toBeEnabled();
    expect(api.fitEstimate).toHaveBeenCalledWith(first.path, 32768, "f16");
    expect(api.ggufInfo).toHaveBeenCalledTimes(2);
    expect(api.hfModelInfo).not.toHaveBeenCalled();
  });

  it("surfaces missing first parts on Storage, without creating a runnable library entry", async () => {
    vi.mocked(api.libraryScan).mockResolvedValueOnce([shard("/other", 2)]);
    render(<Models />);
    expect(await screen.findByText("No models in your library")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Storage" }));
    expect(await screen.findByText("Missing parts 1, 3–4")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Run Big/ })).toBeNull();
  });
});
