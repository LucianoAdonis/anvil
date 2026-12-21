import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Disk, LibraryFile } from "../../lib/api";
import DiskUse, { diskUsage, largestModels } from "./DiskUse";
import { removeSummary } from "./RemoveModel";

const GB = 1e9;
const disk = (mount: string, total: number, free: number): Disk => ({ name: mount, mount, kind: "SSD", total_bytes: total * GB, available_bytes: free * GB });
const file = (path: string, size: number, extra: Partial<LibraryFile> = {}): LibraryFile =>
  ({ path, root: "", repo: null, file_name: path.split("/").pop()!, size: size * GB, mmproj: false, extra_shard: false, model_size: 0, shards: 1, shards_expected: 1, also_at: [], ...extra }) as LibraryFile;

const disks = [disk("C:\\", 1000, 50), disk("E:\\", 4000, 3000)];
const files = [
  file("C:/ai/models/a.gguf", 20),
  file("C:/ai/models/b-00001-of-00002.gguf", 1, { model_size: 90 * GB }),
  file("C:/ai/models/b-00002-of-00002.gguf", 89, { extra_shard: true }),
  file("C:/ai/models/mmproj.gguf", 1, { mmproj: true }),
  file("E:/Anvil/models/c.gguf", 40),
];

describe("disk use", () => {
  it("adds up models per disk, counts split models once, and puts the fullest disk first", () => {
    const rows = diskUsage(files, disks);
    expect(rows.map((r) => [r.disk.mount, r.models, r.modelBytes / GB, r.otherBytes / GB])).toEqual([
      ["C:\\", 2, 110, 840],
      ["E:\\", 1, 40, 960],
    ]);
  });

  it("lists the largest models and opens one", async () => {
    expect(largestModels(files).map((f) => f.file_name)).toEqual(["b-00001-of-00002.gguf", "c.gguf", "a.gguf"]);
    const onSelect = vi.fn();
    render(<DiskUse files={files} disks={disks} onSelect={onSelect} />);
    expect(screen.getByRole("img", { name: /^C:, models/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /largest models/i }));
    await userEvent.click(screen.getAllByRole("button", { name: "Open" })[0]);
    expect(onSelect).toHaveBeenCalledWith("C:/ai/models/b-00001-of-00002.gguf");
  });

  it("says plainly what a delete frees, or that it may not", () => {
    const plan = { items: [{ path: "a", size: 5 * GB, link: false, projector: false }, { path: "b", size: 5 * GB, link: true, projector: false }], freed_bytes: 5 * GB, kept_projectors: [], engines: [], unseen_links: false, profiles: [] };
    expect(removeSummary(plan)).toMatch(/^Deletes 2 files and frees .*This cannot be undone\.$/);
    expect(removeSummary({ ...plan, unseen_links: true })).toMatch(/may not come back/);
  });
});
