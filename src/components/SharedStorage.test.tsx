import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import SharedStorage from "./SharedStorage";

describe("SharedStorage", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows how much space duplicates waste in total", async () => {
    render(<SharedStorage />);
    expect(screen.getByRole("heading", { name: /shared storage/i })).toBeInTheDocument();
    expect(await screen.findByText(/save 24\.3 GiB/i)).toBeInTheDocument();
    expect(screen.getByText("Qwen3.6-UD-Q4_K_XL.gguf")).toBeInTheDocument();
    expect(screen.getByText("C:/ai/models/u/Q/Qwen3.6-UD-Q4_K_XL.gguf")).toBeInTheDocument();
  });

  it("replaces a copy with a hard link after confirmation, keeping the first path", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SharedStorage />);
    const group = (await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf")).closest("article") as HTMLElement;
    await userEvent.click(within(group).getByRole("button", { name: /link copies/i }));
    await waitFor(() =>
      expect(api.libraryDedupe).toHaveBeenCalledWith(
        "C:/Users/me/.lmstudio/models/u/Q/Qwen3.6-UD-Q4_K_XL.gguf",
        "C:/ai/models/u/Q/Qwen3.6-UD-Q4_K_XL.gguf",
      ),
    );
    expect(await within(group).findByText(/linked/i)).toBeInTheDocument();
    expect(api.libraryDuplicates).toHaveBeenCalledTimes(2);
  });

  it("does nothing without confirmation", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<SharedStorage />);
    const group = (await screen.findByText("small.gguf")).closest("article") as HTMLElement;
    await userEvent.click(within(group).getByRole("button", { name: /link copies/i }));
    expect(api.libraryDedupe).not.toHaveBeenCalled();
  });

  it("links the whole library into LM Studio and reports each file", async () => {
    render(<SharedStorage />);
    await userEvent.click(await screen.findByRole("button", { name: /link library into lm studio/i }));
    expect(api.libraryLinkAll).toHaveBeenCalled();
    expect(await screen.findByText(/1 linked, 1 already there, 1 failed/i)).toBeInTheDocument();
    expect(screen.getByText(/different drive/)).toBeInTheDocument();
  });

  it("says when there is nothing to save", async () => {
    vi.mocked(api.libraryDuplicates).mockResolvedValueOnce([]);
    render(<SharedStorage />);
    expect(await screen.findByText(/no duplicate models/i)).toBeInTheDocument();
  });
});
