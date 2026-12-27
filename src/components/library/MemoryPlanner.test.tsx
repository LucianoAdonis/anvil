import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockStorageApi, mockEngineOpsApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), storageApi: mockStorageApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, type FitEstimate } from "../../lib/api";
import { GIB } from "../../lib/format";
import { deferred } from "../../test/deferred";
import { library } from "../../test/fixtures";
import Models from "../../pages/Models";
import MemoryPlanner from "./MemoryPlanner";

const fit: FitEstimate = { total_bytes: 23 * GIB, kv_cache_bytes: 3 * GIB, gpu_fraction: 1, verdict: "fits_vram" };
const props = { path: library[0].path, context: 32768, cache: "f16", trained: 6000, onChoose: vi.fn(), onClose: vi.fn() };

describe("GGUF context and cache planning", () => {
  beforeEach(() => vi.clearAllMocks());

  it("only checks contexts through the trained limit, includes the exact limit and marks individual unavailable estimates", async () => {
    vi.mocked(api.fitEstimate).mockRejectedValueOnce(new Error("unreadable")).mockResolvedValueOnce(null);
    render(<MemoryPlanner {...props} />);
    expect(await screen.findByRole("button", { name: "Use 6,000 tokens with q4_0" })).toBeEnabled();
    expect(screen.getAllByText("Unavailable")).toHaveLength(2);
    expect(api.fitEstimate).toHaveBeenCalledTimes(6);
    expect(vi.mocked(api.fitEstimate).mock.calls.every((call) => call[1] <= 6000)).toBe(true);
    expect(screen.queryByText("32,768")).toBeNull();
    expect(api.engineLaunch).not.toHaveBeenCalled();
  });

  it("bounds concurrent header reads and stops scheduling work on dismissal", async () => {
    const slow = deferred<FitEstimate>();
    vi.mocked(api.fitEstimate).mockReturnValueOnce(slow.promise).mockReturnValueOnce(slow.promise);
    const { unmount } = render(<MemoryPlanner {...props} trained={null} />);
    expect(api.fitEstimate).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/trained context is unknown/i)).toBeVisible();
    unmount();
    await act(async () => slow.resolve(fit));
    expect(api.fitEstimate).toHaveBeenCalledTimes(2);
  });

  it("shows a trained-context warning, refuses invalid contexts and applies a custom scenario to estimates only", async () => {
    const user = userEvent.setup();
    const info = await api.ggufInfo(library[0].path);
    vi.mocked(api.ggufInfo).mockResolvedValueOnce({ ...info, context_length: 12288 });
    render(<Models />);
    await user.click(await screen.findByText(library[0].file_name));
    await user.click(await screen.findByText("Model details and memory estimate"));
    expect(await screen.findByText(/above the trained context of 12,288/i)).toBeVisible();
    const input = screen.getByRole("spinbutton");
    await user.clear(input);
    expect(screen.getByText(/enter a positive whole number/i)).toBeVisible();
    expect(api.fitEstimate).not.toHaveBeenCalledWith(library[0].path, 0, "f16");
    await user.type(input, "7000");
    const plan = screen.getByRole("button", { name: "Compare contexts and caches" });
    await user.click(plan);
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByRole("button", { name: "Use 7,000 tokens with f16" })).toHaveAttribute("aria-pressed", "true");
    await user.click(await dialog.findByRole("button", { name: "Use 8,192 tokens with q8_0" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(input).toHaveValue(8192);
    expect(screen.getByRole("combobox", { name: /KV cache/i })).toHaveValue("q8_0");
    expect(api.fitEstimate).toHaveBeenLastCalledWith(library[0].path, 8192, "q8_0");
    expect(api.engineLaunch).not.toHaveBeenCalled();
    expect(api.profileSave).not.toHaveBeenCalled();
  });
});
